// DMs, escrita (spec 4.2, 3.6 e 5.3): ig_responder_dm, ig_enviar_midia_dm e ig_reagir_dm, todas em `POST /{ig}/messages`.
//
// Ordem fixa de responder e mandar mídia: validar a entrada -> janela de 24 h (fechada: recusa, sem prévia) ->
// pedido de confirmação (prévia + clique) -> enviar -> registrar. Nada do arquivo local sai antes do clique:
// depois dele, o arquivo sobe direto para a Meta (`POST /{ig}/message_attachments`, multipart) e a mensagem
// vai com o `attachment_id`. Mídia por `url` https segue como está, sem upload.
// Reagir NÃO abre prévia (dá para desfazer): confere a janela, envia e registra.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { executarEscritaDireta } from "../escrita-direta.ts";
import { AVISO_DE_TAMANHO, IdSchema, IgsidSchema, expandirCaminho, nomeDaConta, PreviaIdSchema, pertoDoLimite, semNada } from "./comum.ts";
import type { Preparo, Previa } from "../confirmacao.ts";
import type { Contexto } from "../contexto.ts";
import { calcularJanela, janelaDoUsuario, type Janela } from "../janela.ts";
import type { ConversaVista } from "../autorizacao.ts";
import { conferirExtensaoDaUrl, validarArquivoDeDm, type TipoDeAnexo } from "../midia-dm.ts";
import { sha256DoArquivo } from "../publicacao.ts";
import { conferirPrevia } from "../escrita.ts";
import { formatarLocal } from "../fuso.ts";
import { resolverImagensDoCartao } from "../imagem-do-cartao.ts";
import { visualDoCartao } from "../previa-visual.ts";
import { registrarEscrita, registrarEscritaDireta, respostaJson } from "../respostas.ts";
import { comecaComSaudacaoEArroba, corrigirSaudacaoComArroba, lerPrimeiroNome, montarTextoDaPessoa } from "../mensagem-unica.ts";
import { BotoesSchema, CartaoSchema, DESCRICAO_DAS_RESPOSTAS_RAPIDAS, RespostasRapidasSchema, cartaoUsaNome, conferirEnfeites, conferirTextoComBotoes, DESCRICAO_DO_CARTAO, DESCRICAO_DOS_BOTOES, enfeitesDe, linhasDosEnfeites, mensagemComBotoes, MAXIMO_DO_TEXTO_COM_BOTOES, montarCartaoDaPessoa, montarMensagem, textoDaMensagem, type Enfeites, type MensagemComModelo, type MensagemDeTexto } from "../botoes-e-cartao.ts";

export const LIMITE_DE_TEXTO_BYTES = 1000;

/** As regras do texto de uma DM. Valem para a ferramenta e para o texto editado no cartão (ficha 16). */
export function conferirTextoDeDm(texto: string): void {
  const bytes = Buffer.byteLength(texto, "utf8");
  if (texto.trim() === "") throw new Error("O texto está vazio.");
  if (bytes > LIMITE_DE_TEXTO_BYTES) throw new Error(`Texto grande demais: ${bytes} bytes (o limite da Meta é ${LIMITE_DE_TEXTO_BYTES}). Encurte e tente de novo. Nada foi enviado.`);
}

const TIPOS: ReadonlyArray<TipoDeAnexo> = ["image", "video", "audio", "file"];
const ROTULO_DO_TIPO: Record<TipoDeAnexo, string> = { image: "imagem", video: "vídeo", audio: "áudio", file: "arquivo" };


interface JanelaAberta {
  conversa_id: string;
  usuario_id: string;
  username: string | null;
  janela: Janela & { aberta: true; ate: string };
  /** `@fulano` ou o IGSID, para as frases e a prévia. */
  nome: string;
}

/** Acha a conversa e confere a janela de 24 h. Recusa sem nada enviado e sem abrir confirmação. */
export async function exigirJanelaAberta(ctx: Contexto, usuarioId: string, signal: AbortSignal, opcoes: { vista?: ConversaVista; dicaDaListagem?: boolean } = {}): Promise<JanelaAberta> {
  // 0.6.0: com o que a listagem `sem_resposta` viu (até 60 minutos), a janela sai daquele dado, sem buscar nas 100 conversas.
  // A regra é a mesma (`calcularJanela`, 24 h da última mensagem da pessoa): só muda de onde o dado vem.
  const achada = opcoes.vista
    ? ({
        encontrada: true,
        conversa_id: opcoes.vista.conversa_id,
        usuario_id: usuarioId,
        username: opcoes.vista.username,
        janela: calcularJanela([{ from: { id: usuarioId }, created_time: new Date(opcoes.vista.ultima_da_pessoa_ms).toISOString() }], ctx.config.contaId, Date.now()),
      } as const)
    : await janelaDoUsuario(ctx, usuarioId, { signal });
  if (!achada.encontrada) {
    throw new Error(
      opcoes.dicaDaListagem
        ? "Não achei conversa com essa pessoa nas 100 mais recentes: rode ig_listar_conversas com sem_resposta para eu achar esta pessoa. A Meta só deixa responder quem já escreveu para a conta. Nada foi enviado."
        : "Não achei conversa com essa pessoa nas 100 mais recentes. A Meta só deixa responder quem já escreveu para a conta. Nada foi enviado.",
    );
  }
  const nome = achada.username ? `@${achada.username}` : `IGSID ${achada.usuario_id}`;
  const { janela } = achada;
  if (janela.ultima_da_pessoa === null || janela.ate === null) {
    throw new Error(`${nome} nunca escreveu para a conta: a Meta só deixa responder depois que a pessoa escreve. Nada foi enviado.`);
  }
  if (!janela.aberta) {
    throw new Error(
      `Fora da janela de 24 h: a última mensagem de ${nome} foi em ${formatarLocal(janela.ultima_da_pessoa)}. ` +
        `A Meta só permite responder até ${formatarLocal(janela.ate)}. Nada foi enviado.`,
    );
  }
  return { conversa_id: achada.conversa_id, usuario_id: achada.usuario_id, username: achada.username, janela: { ...janela, aberta: true, ate: janela.ate }, nome };
}

/** `@fulano`, ou nada quando a conversa não trouxe o @ (o formulário não mostra IGSID). */
const arrobaDoAlvo = (alvo: Pick<JanelaAberta, "username">): string | undefined => (alvo.username ? `@${alvo.username}` : undefined);

/**
 * Os avisos de DM que mudam a decisão: só o texto perto do limite (0.8.2). A hora em que a janela de 24 h fecha saiu do
 * formulário na 0.8.4 (pedido do dono: dado técnico que não muda a decisão); se ela fechar antes do envio, o resultado
 * daquela pessoa já diz.
 */
function avisosDeDm(_alvo: JanelaAberta, tamanhoDoTexto: number | null, caracteresComBotoes: number | null = null): string[] {
  if (caracteresComBotoes !== null) return pertoDoLimite(caracteresComBotoes, MAXIMO_DO_TEXTO_COM_BOTOES) ? [AVISO_DE_TAMANHO] : [];
  return tamanhoDoTexto !== null && pertoDoLimite(tamanhoDoTexto, LIMITE_DE_TEXTO_BYTES) ? [AVISO_DE_TAMANHO] : [];
}

/** O tamanho do arquivo, como o dono lê: "1,2 MB" ou "340 KB". */
const tamanhoLegivel = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

const caminhoDeEnvio = (ctx: Contexto): string => `${ctx.config.contaId}/messages`;

/** Corpo exato que vai para a Meta (e que o pedido guarda e confere por hash). */
interface CorpoDeDm {
  recipient: { id: string };
  message: MensagemDeTexto | { attachment: { type: TipoDeAnexo; payload: { url: string } | { attachment_id: string } } } | MensagemComModelo;
}

/**
 * Anexo do computador: o pedido guarda só o que o arquivo era na prévia (o caminho e o SHA-256). Os bytes sobem
 * depois do clique; se o arquivo mudou, nada é enviado.
 */
interface CorpoDeAnexoLocal {
  recipient: { id: string };
  arquivo_local: { tipo: TipoDeAnexo; caminho: string; mime: string; extensao: string; sha256: string };
}

/** Sobe o anexo direto para a Meta e manda a mensagem com o `attachment_id`. */
async function enviarAnexoLocal(ctx: Contexto, c: CorpoDeAnexoLocal): Promise<Record<string, unknown>> {
  const { tipo, caminho, mime, extensao, sha256 } = c.arquivo_local;
  const bytes = await readFile(caminho);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`O arquivo ${basename(caminho)} mudou depois da prévia. Nada foi enviado; peça a prévia de novo.`);
  }
  const formulario = new FormData();
  formulario.set("platform", "instagram");
  formulario.set("message", JSON.stringify({ attachment: { type: tipo } }));
  formulario.set("filedata", new Blob([new Uint8Array(bytes)], { type: mime }), `anexo.${extensao}`);
  // ENVIO de mídia (Send API, áudio e vídeo: teto menor): espaçador de 200 ms, antes do upload e antes da mensagem.
  await ctx.espacadorEnvioMidia.esperar();
  const anexo = await ctx.graph.postMultipart<{ attachment_id?: string }>(`${ctx.config.contaId}/message_attachments`, formulario);
  if (typeof anexo.attachment_id !== "string" || anexo.attachment_id === "") {
    throw new Error("A Meta não devolveu o ID do anexo. Nada foi enviado; tente de novo.");
  }
  const corpo: CorpoDeDm = { recipient: c.recipient, message: { attachment: { type: tipo, payload: { attachment_id: anexo.attachment_id } } } };
  await ctx.espacadorEnvioMidia.esperar();
  return ctx.graph.post<Record<string, unknown>>(caminhoDeEnvio(ctx), corpo as unknown as Record<string, unknown>);
}

function urlHttpsValida(bruta: string): URL {
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    throw new Error("A `url` não é um endereço válido.");
  }
  if (url.protocol !== "https:") throw new Error("A `url` precisa começar com https://.");
  if (url.username !== "" || url.password !== "") throw new Error("A `url` não pode ter usuário e senha.");
  return url;
}

/**
 * Valida e monta tudo de `ig_responder_dm` (a ferramenta e o lote usam esta mesma função): o texto, a conversa e a janela de
 * 24 h (fechada: recusa), e a prévia. `reconferir` (só o lote usa) olha a janela de novo logo antes de enviar o item.
 */
export async function prepararRespostaDeDm(
  ctx: Contexto,
  args: { usuario_id: string; texto?: string },
  signal: AbortSignal,
  autorizado?: { conversa_id?: string },
  opcoes: { modelo?: string; /** 0.9.0: botões OU cartão (0.10.0: ou respostas rápidas), já conferidos (`conferirEnfeites`). */ enfeites?: Enfeites; /** 0.10.0: sobe as fotos do computador do cartão e confere que as imagens abrem (depois da janela de 24 h). A autorização em massa não usa: o cartão dela já é https. */ subirImagens?: boolean } = {},
): Promise<Preparo<CorpoDeDm>> {
  const modelo = opcoes.modelo;
  let enfeites = opcoes.enfeites ?? {};
  const comBotoes = enfeites.botoes !== undefined;
  const comCartao = enfeites.cartao !== undefined;
  if (comCartao && (modelo !== undefined || (args.texto ?? "").trim() !== "")) throw new Error("Com `cartao` não há texto: o cartão tem título e subtítulo. Tire o `texto` (e o `texto_comum`) ou use `botoes`, que levam texto.");
  /** O texto cabe? Com botões, o limite é o do modelo de botões (640 caracteres); sem, o da DM (1.000 bytes). */
  const conferirTexto = (t: string) => (comBotoes ? conferirTextoComBotoes(t) : conferirTextoDeDm(t));
  // Com `modelo` (0.8.3, mensagem igual para todos) o texto sai depois de achar a pessoa; sem ele, é o texto do item, conferido já.
  if (modelo === undefined && !comCartao) conferirTexto(args.texto ?? "");

  // 0.6.0 (só com autorização): usa o que a listagem `sem_resposta` viu da pessoa, se tiver até 60 minutos; senão, a busca de sempre.
  let vista: { vista: ConversaVista; fresca: boolean } | undefined;
  if (autorizado) {
    vista = ctx.conversasVistas.obter(args.usuario_id);
    if (autorizado.conversa_id !== undefined && vista?.vista.conversa_id !== autorizado.conversa_id) {
      throw new Error("O conversa_id não é a conversa dessa pessoa (ou ela não apareceu na listagem): rode ig_listar_conversas com sem_resposta e use o `id` da conversa dela. Nada foi enviado.");
    }
  }
  const alvo = await exigirJanelaAberta(ctx, args.usuario_id, signal, autorizado ? { ...(vista?.fresca ? { vista: vista.vista } : {}), dicaDaListagem: true } : {});
  // 0.10.0: a foto do computador sobe e toda imagem do cartão é conferida (abre?) ANTES do formulário; a janela de 24 h já está conferida.
  if (opcoes.subirImagens === true && enfeites.cartao) enfeites = await resolverImagensDoCartao(ctx, enfeites, signal);
  // 0.8.3: o primeiro nome vem do perfil (uma leitura). Com modelo, sempre (o dono pode pôr {nome} na edição); sem modelo, só quando o
  // texto começa com saudação e o @ da pessoa, que vira o nome ("Oi @fulano!" vira "Oi, Fulano!", ou "Oi!" se não há nome).
  // 0.9.0: no cartão, só quando algum título ou subtítulo tem {nome}.
  let nome: string | null | undefined;
  let texto = "";
  let enfeitesDaPessoa: Enfeites = enfeites;
  if (comCartao) {
    if (cartaoUsaNome(enfeites.cartao!)) {
      nome = await lerPrimeiroNome(ctx, alvo.usuario_id, signal);
      try {
        enfeitesDaPessoa = { ...enfeites, cartao: montarCartaoDaPessoa(enfeites.cartao!, nome) };
      } catch (erro) {
        throw new Error(`Para ${alvo.nome}: ${erro instanceof Error ? erro.message : String(erro)}`);
      }
    }
  } else if (modelo !== undefined) {
    nome = await lerPrimeiroNome(ctx, alvo.usuario_id, signal);
    texto = montarTextoDaPessoa("dm", modelo, { usuario: alvo.username, nome });
  } else {
    texto = args.texto ?? "";
    if (comecaComSaudacaoEArroba(texto, alvo.username)) {
      nome = await lerPrimeiroNome(ctx, alvo.usuario_id, signal);
      texto = corrigirSaudacaoComArroba(texto, alvo.username, nome);
    }
  }
  if (!comCartao) {
    try {
      conferirTexto(texto);
    } catch (erro) {
      // No texto montado com o nome, o dono precisa saber qual pessoa estourou.
      if (modelo !== undefined) throw new Error(`Para ${alvo.nome}: ${erro instanceof Error ? erro.message : String(erro)}`);
      throw erro;
    }
  }
  const corpo: CorpoDeDm = { recipient: { id: alvo.usuario_id }, message: montarMensagem(texto, enfeitesDaPessoa) };
  const linhasDoEnfeite = linhasDosEnfeites(enfeitesDaPessoa);
  return {
    corpo,
    pessoa: { usuario: alvo.username, nome },
    previa: (c): Previa => {
      const texto = textoDaMensagem(c.message);
      const medida = comBotoes ? `${[...texto].length} de ${MAXIMO_DO_TEXTO_COM_BOTOES} caracteres` : `${Buffer.byteLength(texto, "utf8")} de ${LIMITE_DE_TEXTO_BYTES} bytes`;
      return {
        titulo: `Responder DM em nome de ${nomeDaConta(ctx)}`,
        conta: nomeDaConta(ctx),
        alvo: `IGSID ${alvo.usuario_id}`,
        ...(alvo.username ? { conteudo_de_terceiros: { username: `@${alvo.username}` } } : {}),
        ...(comCartao ? {} : { texto }),
        detalhes: [`Janela aberta até ${formatarLocal(alvo.janela.ate)}`, ...(comCartao ? [] : [`Tamanho: ${medida}`]), ...linhasDoEnfeite],
        botao: "Enviar",
        ...(comCartao ? { visual: visualDoCartao(ctx, enfeitesDaPessoa, arrobaDoAlvo(alvo) ?? undefined)! } : {}),
        formulario: {
          blocos: [[`Responder ${arrobaDoAlvo(alvo) ?? "esta pessoa"} por DM.`], ...(linhasDoEnfeite.length > 0 ? [linhasDoEnfeite] : [])],
          avisos: comCartao ? [] : avisosDeDm(alvo, comBotoes ? null : Buffer.byteLength(texto, "utf8"), comBotoes ? [...texto].length : null),
          campo: "Mensagem",
          quem: arrobaDoAlvo(alvo) ?? "Esta pessoa",
          ...(linhasDoEnfeite.length > 0 ? { enfeites: linhasDoEnfeite } : {}),
        },
      };
    },
    enviar: (c) => ctx.graph.post<Record<string, unknown>>(caminhoDeEnvio(ctx), c as unknown as Record<string, unknown>),
    edicao: {
      limite: comBotoes ? MAXIMO_DO_TEXTO_COM_BOTOES : LIMITE_DE_TEXTO_BYTES,
      unidade: comBotoes ? ("caracteres" as const) : ("bytes" as const),
      comTexto: (novo: string): CorpoDeDm => {
        // Cartão: não tem texto para editar; o corpo fica como está.
        if (comCartao) return corpo;
        conferirTexto(novo);
        return { recipient: corpo.recipient, message: comBotoes ? mensagemComBotoes(novo, enfeites.botoes!) : montarMensagem(novo, enfeites) };
      },
    },
    // O sinal da primeira chamada já acabou quando o dono responde: a reconferência usa um sinal só dela.
    reconferir: async () => {
      await exigirJanelaAberta(ctx, args.usuario_id, new AbortController().signal);
    },
  };
}

/** O resultado de uma resposta enviada (ou não) com a autorização em massa. */
export interface ResultadoAutorizado {
  usuario_id: string;
  estado: "enviado" | "pulado" | "erro";
  /** Só em "pulado": por que não foi (a autorização, não a Meta). */
  motivo?: string;
  /** Só em "erro": a frase da Meta ou da validação, já traduzida. */
  erro?: string;
  /** Só em "enviado": o que a Meta devolveu. */
  resultado?: Record<string, unknown>;
  frase: string;
}

/**
 * 0.6.0: UMA resposta de DM por texto com a autorização em massa, sem formulário. É o mesmo `prepararRespostaDeDm` da ferramenta
 * individual (texto, janela de 24 h, prévia) e a mesma conferência de segredos da prévia. Antes de gastar chamadas na Meta, confere
 * a autorização (prazo, limite, uma por pessoa); só reserva a vaga depois de a resposta ser válida; envia com o espaçador;
 * e conta na autorização só se o envio deu certo. Nunca lança: o item vira "pulado" ou "erro" e quem chama segue.
 * O registro leva `confirmacao: "autorizacao"`, o id da autorização, o IGSID e o tamanho do texto, nunca o texto.
 */
export async function enviarDmAutorizado(ctx: Contexto, autorizacao: string, argumentos: { usuario_id: string; texto?: string; conversa_id?: string }, signal: AbortSignal, via: string, modelo?: string, enfeites: Enfeites = {}): Promise<ResultadoAutorizado> {
  // 0.9.0: com cartão na autorização o cartão sai no lugar do texto: o `texto` e o modelo do item são ignorados.
  const { texto: _ignorado, ...semTexto } = argumentos;
  const args: { usuario_id: string; texto?: string; conversa_id?: string } = enfeites.cartao ? semTexto : argumentos;
  const modeloDoItem = enfeites.cartao ? undefined : modelo;
  const quem = `IGSID ${args.usuario_id}`;
  const pulado = (motivo: string): ResultadoAutorizado => ({ usuario_id: args.usuario_id, estado: "pulado", motivo, frase: `${quem}: pulado, ${motivo}.` });
  const registroBase = { ferramenta: "ig_responder_dm", via, autorizacao, alvo: quem, confirmacao: "autorizacao", ...(enfeites.botoes ? { botoes: enfeites.botoes.length } : {}), ...(enfeites.cartao ? { cartao: enfeites.cartao.length } : {}), ...(enfeites.respostas_rapidas ? { respostas_rapidas: enfeites.respostas_rapidas.length } : {}) };
  let noRegistro: Record<string, unknown> = { ...registroBase, ...(args.texto !== undefined && modeloDoItem === undefined ? { caracteres: [...args.texto].length } : {}) };
  const antes = await ctx.autorizacoes.conferir(args.usuario_id);
  if (!antes.ok) return pulado(antes.motivo);
  let reservado: string | undefined;
  let reservadoPor: string | undefined;
  try {
    const p = await prepararRespostaDeDm(ctx, args, signal, { ...(args.conversa_id !== undefined ? { conversa_id: args.conversa_id } : {}) }, { ...(modeloDoItem !== undefined ? { modelo: modeloDoItem } : {}), enfeites });
    const previa = p.previa(p.corpo);
    // O tamanho do texto que vai sair (montado com o nome, ou corrigido), nunca o texto.
    noRegistro = { ...registroBase, caracteres: [...textoDaMensagem(p.corpo.message)].length };
    conferirPrevia(previa);
    const idReal = p.corpo.recipient.id;
    const reserva = await ctx.autorizacoes.reservar(idReal);
    if (!reserva.ok) return pulado(reserva.motivo);
    reservado = idReal;
    reservadoPor = reserva.id;
    // ENVIO (Send API, POST em /messages): espaçador de 100 ms. A leitura da conversa, se precisar, usa o de 500 ms dentro de `prepararRespostaDeDm`.
    await ctx.espacadorEnvio.esperar(signal);
    const resultado = await p.enviar(p.corpo, { pedido: `autorizacao-${autorizacao}` });
    reservado = undefined;
    await ctx.autorizacoes.confirmarEnvio(idReal, previa.conteudo_de_terceiros?.username ?? null, "dm", reservadoPor);
    await ctx.registro.gravar({ evento: "enviado", ...noRegistro, resultado });
    return { usuario_id: args.usuario_id, estado: "enviado", resultado, frase: `${quem}: enviado.` };
  } catch (e) {
    if (reservado !== undefined) await ctx.autorizacoes.liberar(reservado, "dm", reservadoPor).catch(() => undefined);
    const erro = semNada(e);
    await ctx.registro.gravar({ evento: "erro", ...noRegistro, resultado: { erro } });
    return { usuario_id: args.usuario_id, estado: "erro", erro, frase: `${quem}: erro: ${erro}` };
  }
}

export function registrarDmsEscrita(server: McpServer, _base: Contexto): void {
  registrarEscrita(
    server,
    "ig_responder_dm",
    { destrutiva: false, idempotente: false },
    {
      title: "Responder DM",
      description:
        "Responde com texto uma DM de quem escreveu para a conta (até 1.000 bytes em UTF-8). Cumprimente pelo primeiro nome do perfil quando houver (\"Oi, Gisele!\"), nunca pelo @ (\"Oi @giselesarinhoia!\"): o @ só entra em resposta pública a comentário. Se o texto começar com saudação e o @ da pessoa, o servidor troca o @ pelo primeiro nome do perfil (ou tira, se não houver) e o formulário mostra o texto já corrigido. Só dá para responder até 24 h depois da última mensagem da pessoa: fora disso a ferramenta recusa e não abre prévia. " +
        "Pede o sim do dono da conta e SÓ envia depois dele: no formulário do app (aba Code), com o texto já preenchido para editar. Só existe na aba Code: na conversa comum não aparece e responde \"Bloqueado\". " +
        "Com `botoes` (de 1 a 3 botões com link) o texto vai acima deles (até 640 caracteres); com `cartao`, sai um cartão (imagem, título, botões) no lugar do texto. O formulário mostra o título e o endereço de cada botão. " +
        "Com `respostas_rapidas` (de 1 a 13 quick replies de texto, `[{titulo, payload?}]`, título até 20 caracteres) o texto leva botões de resposta rápida logo abaixo; não combinam com `botoes` nem `cartao`. O `payload` do toque só chega por webhook: com o webhook com fila ligado, leia com `ig_eventos_recebidos`. Telefone e e-mail (`user_phone_number`, `user_email`) estão desligados no Instagram e são recusados. " +
        "Exceção: com uma autorização ativa (o dono a deu antes, com ig_autorizar_respostas), envia direto, sem formulário, contando no limite dela, e só uma resposta por pessoa; veja ig_estado_da_autorizacao. Com a autorização ativa, os botões, o cartão ou as respostas rápidas que saem são os que o dono aprovou nela; se você mandar `botoes`, `cartao` ou `respostas_rapidas` aqui, a resposta NÃO usa a autorização e pede o formulário. " +
        'Exemplos: "responde o @fulano com o link do material", "manda um obrigado para quem escreveu agora".',
      inputSchema: z.strictObject({
        previa_id: PreviaIdSchema,
        usuario_id: IgsidSchema.describe("IGSID da pessoa (o `id` do participante em ig_listar_conversas)"),
        texto: z.string().min(1).optional().describe("Texto da resposta, até 1.000 bytes em UTF-8 (emoji conta 4 bytes; com `botoes`, até 640 caracteres). Obrigatório, a não ser que mande `cartao`"),
        botoes: BotoesSchema.optional().describe(DESCRICAO_DOS_BOTOES),
        cartao: CartaoSchema.optional().describe(DESCRICAO_DO_CARTAO),
        respostas_rapidas: RespostasRapidasSchema.optional().describe(DESCRICAO_DAS_RESPOSTAS_RAPIDAS),
      }),
    },
    async ({ botoes, cartao, respostas_rapidas, ...args }, mcp, escrever, ctx) => {
      const enfeites = conferirEnfeites({ botoes, cartao, respostas_rapidas }, { imagemLocal: true });
      const pediuEnfeite = botoes !== undefined || cartao !== undefined || respostas_rapidas !== undefined;
      // 0.6.0: com uma autorização ativa (dada pelo dono no formulário, com limite e prazo), a resposta sai direto, contando nela.
      // 0.9.0: botão ou cartão que o Claude pede aqui não foi aprovado pelo dono: vai pelo formulário, que o mostra.
      const autorizacao = pediuEnfeite ? undefined : await ctx.autorizacoes.ativa();
      if (autorizacao?.dm) {
        if (autorizacao.cartao === null && args.texto === undefined) throw new Error("Falta o `texto` da DM.");
        const r = await enviarDmAutorizado(ctx, autorizacao.id, args, mcp.mcpReq.signal, "ig_responder_dm", undefined, enfeitesDe(autorizacao));
        if (r.estado === "erro") throw new Error(r.erro);
        const saldo = await ctx.autorizacoes.ultima();
        return respostaJson({ ...r, autorizacao_id: autorizacao.id, ...(saldo ? { saldo: { limite: saldo.limite, usadas: saldo.usadas, restantes: saldo.restantes, ate: saldo.ate, ativa: saldo.ativa } } : {}) });
      }
      if (enfeites.cartao === undefined && args.texto === undefined) throw new Error("Falta o `texto` da DM (ou mande um `cartao`).");
      const p = await prepararRespostaDeDm(ctx, args, mcp.mcpReq.signal, undefined, { enfeites, subirImagens: true });
      // Cartão não tem texto para o dono editar: o formulário é só a confirmação.
      return escrever("ig_responder_dm", p.corpo, p.previa, p.enviar, enfeites.cartao ? undefined : p.edicao);
    },
  );

  registrarEscrita(
    server,
    "ig_enviar_midia_dm",
    { destrutiva: false, idempotente: false },
    {
      title: "Mandar mídia por DM",
      description:
        "Manda uma imagem, vídeo, áudio ou arquivo por DM para quem escreveu para a conta, a partir de um `arquivo` local ou de uma `url` https. " +
        "Formatos: imagem png ou jpeg até 8 MB; vídeo mp4, ogg, avi, mov ou webm até 25 MB; áudio aac, m4a, wav ou mp4 até 25 MB; arquivo só pdf até 25 MB. " +
        "Só dá para mandar até 24 h depois da última mensagem da pessoa: fora disso recusa e não abre prévia. " +
        "O arquivo local só sai do computador depois do sim do dono da conta, e sobe direto para a Meta (não precisa de configuração nenhuma). Pede o sim no formulário do app (aba Code) e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde \"Bloqueado\".",
      inputSchema: z.strictObject({
        usuario_id: IgsidSchema.describe("IGSID da pessoa"),
        tipo: z.enum(["image", "video", "audio", "file"]).describe("Tipo do anexo"),
        arquivo: z.string().min(1).max(1024).optional().describe("Caminho do arquivo no computador (ou use `url`)"),
        url: z.string().min(1).max(2000).optional().describe("Endereço https público da mídia (ou use `arquivo`); é usado como está, sem upload"),
      }),
    },
    async (args, mcp, escrever, ctx) => {
      if ((args.arquivo === undefined) === (args.url === undefined)) throw new Error("Passe `arquivo` OU `url`, um dos dois.");
      const tipo: TipoDeAnexo = args.tipo;
      if (!TIPOS.includes(tipo)) throw new Error(`Tipo inválido: ${String(tipo)}.`);

      // 1. validar a entrada
      let origem: string;
      /** O nome e o tamanho do arquivo, como o formulário os mostra. */
      let oQueVai: string;
      /** Onde está o arquivo, para o formulário (que não mostra a mídia). */
      let onde: string;
      let local: CorpoDeAnexoLocal["arquivo_local"] | null = null;
      let url: string | null = null;
      if (args.arquivo !== undefined) {
        const caminho = expandirCaminho(args.arquivo);
        const { tamanho, formato } = await validarArquivoDeDm(tipo, caminho);
        origem = `Arquivo local: ${basename(caminho)} (${Math.max(1, Math.round(tamanho / 1000))} KB, ${formato.ext})`;
        onde = `Caminho: ${caminho}`;
        oQueVai = `${basename(caminho)} (${tamanhoLegivel(tamanho)})`;
        local = { tipo, caminho, mime: formato.tipo, extensao: formato.ext, sha256: await sha256DoArquivo(caminho) };
      } else {
        const alvoUrl = urlHttpsValida(args.url!);
        conferirExtensaoDaUrl(tipo, alvoUrl);
        url = alvoUrl.toString();
        origem = `URL: ${alvoUrl.origin}${alvoUrl.pathname}${alvoUrl.search ? " (com parâmetros, não mostrados)" : ""}`;
        onde = `Link: ${alvoUrl.origin}${alvoUrl.pathname}${alvoUrl.search ? " (com parâmetros, não mostrados)" : ""}`;
        oQueVai = alvoUrl.pathname.split("/").filter(Boolean).pop() ?? alvoUrl.host;
      }

      // 2. janela de 24 h: fechada, recusa sem abrir confirmação
      const alvo = await exigirJanelaAberta(ctx, args.usuario_id, mcp.mcpReq.signal);

      // 3. pedido de confirmação, envio (o anexo sobe só agora) e registro (o pedido grava)
      const montarPrevia = (): Previa => ({
        titulo: `Mandar ${ROTULO_DO_TIPO[tipo]} por DM em nome de ${nomeDaConta(ctx)}`,
        conta: nomeDaConta(ctx),
        alvo: `IGSID ${alvo.usuario_id}`,
        ...(alvo.username ? { conteudo_de_terceiros: { username: `@${alvo.username}` } } : {}),
        detalhes: [`Janela aberta até ${formatarLocal(alvo.janela.ate)}`, origem],
        arquivos: [onde],
        botao: "Enviar",
        formulario: {
          blocos: [[`Enviar por DM${arrobaDoAlvo(alvo) ? ` para ${arrobaDoAlvo(alvo)}` : ""}: ${oQueVai}.`]],
          avisos: avisosDeDm(alvo, null),
          campo: "Enviar",
        },
      });
      if (local !== null) {
        const corpo: CorpoDeAnexoLocal = { recipient: { id: alvo.usuario_id }, arquivo_local: local };
        return escrever("ig_enviar_midia_dm", corpo, montarPrevia, (c) => enviarAnexoLocal(ctx, c));
      }
      const corpo: CorpoDeDm = { recipient: { id: alvo.usuario_id }, message: { attachment: { type: tipo, payload: { url: url! } } } };
      return escrever("ig_enviar_midia_dm", corpo, montarPrevia, async (c) => {
        await ctx.espacadorEnvioMidia.esperar();
        return ctx.graph.post<Record<string, unknown>>(caminhoDeEnvio(ctx), c as unknown as Record<string, unknown>);
      });
    },
  );

  registrarEscritaDireta(
    server,
    "ig_reagir_dm",
    { destrutiva: false, idempotente: true },
    {
      title: "Reagir a uma DM",
      description:
        "Reage com um emoji (ou `love`) a uma mensagem da pessoa, ou tira a reação (`remover: true`). Dá para desfazer, então NÃO abre prévia: vai direto e fica no registro de ações. " +
        "Só vale dentro da janela de 24 h da conversa. Passe `reacao` OU `remover: true`. " +
        'Exemplos: "dá um coração na última mensagem do @fulano", "tira a reação".',
      inputSchema: z.strictObject({
        usuario_id: IgsidSchema.describe("IGSID da pessoa"),
        mensagem_id: IdSchema.describe("ID da mensagem a reagir (de ig_ler_conversa)"),
        reacao: z.string().min(1).max(32).optional().describe("Emoji ou `love`; reagir de novo troca a reação"),
        remover: z.boolean().optional().describe("true tira a reação"),
      }),
      outputSchema: z.object({
        acao: z.enum(["react", "unreact"]),
        mensagem_id: z.string(),
        reacao: z.string().optional(),
        resultado: z.record(z.string(), z.unknown()),
      }),
    },
    async (args, mcp, ctx) => {
      const remover = args.remover === true;
      if (remover === (args.reacao !== undefined)) throw new Error("Passe `reacao` (para reagir) OU `remover: true` (para tirar a reação), um dos dois.");
      const alvo = await exigirJanelaAberta(ctx, args.usuario_id, mcp.mcpReq.signal);

      const acao = remover ? "unreact" : "react";
      const corpo = {
        recipient: { id: alvo.usuario_id },
        sender_action: acao,
        payload: remover ? { message_id: args.mensagem_id } : { message_id: args.mensagem_id, reaction: args.reacao! },
      };
      const resultado = await executarEscritaDireta(
        ctx,
        {
          ferramenta: "ig_reagir_dm",
          alvo: alvo.username ? `@${alvo.username} (IGSID ${alvo.usuario_id})` : `IGSID ${alvo.usuario_id}`,
          // A API não lê a reação anterior: para desfazer, tire a reação (ou reaja de novo com o emoji antigo, se o dono da conta souber qual era).
          desfazer: remover ? "reagir de novo com o emoji anterior (a API não informa qual era)" : "ig_reagir_dm com remover: true",
          detalhes: { acao, mensagem_id: args.mensagem_id, ...(remover ? {} : { reacao: args.reacao }) },
        },
        async () => {
          await ctx.espacadorEnvio.esperar(mcp.mcpReq.signal);
          return ctx.graph.post<Record<string, unknown>>(caminhoDeEnvio(ctx), corpo, {}, { signal: mcp.mcpReq.signal });
        },
      );
      return respostaJson({ acao, mensagem_id: args.mensagem_id, ...(remover ? {} : { reacao: args.reacao }), resultado });
    },
  );
}
