// 0.10.0, etapa C2: agendamento de posts. Quatro ferramentas, todas falando com o Worker (pasta `webhook-fila/`), que publica na hora
// marcada com o computador desligado:
// - `ig_agendar`: os mesmos campos de `ig_publicar_*` mais `quando` e `conta`. Valida no Mac, abre o formulário (conta e cliente, mídia, legenda,
//   "qui 11/12 às 19:00 (São Paulo)") e a prévia visual; só DEPOIS do sim sobe os arquivos do computador para o Uploadcare (guardados até
//   a hora de publicar) e entrega o pedido ao Worker. Na hora de publicar, ninguém é perguntado: o sim é este;
// - `ig_listar_agendados` (leitura livre): por conta, por cliente ou todos, com o estado de cada um;
// - `ig_reagendar` e `ig_cancelar_agendado`: pelo formulário.
// Sem Worker ligado (ou sem a senha de administração dele), cada ferramenta diz em uma frase como ligar.

import { stat } from "node:fs/promises";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { EdicaoDeTexto, Previa } from "../confirmacao.ts";
import type { Contexto } from "../contexto.ts";
import { formatarLonga, formatarLongaComFuso, fusoDaMaquina } from "../fuso.ts";
import { LIMITE_DO_VIDEO_HOSPEDADO_BYTES } from "../hospedagem.ts";
import { type ItemDePublicacao, sha256DoArquivo, conferirComplemento, type CorpoDePublicacao } from "../publicacao.ts";
import { derivarContexto, rotuloDaConta } from "../contas.ts";
import { avisoDaVersaoDoWorker, contasEmTexto, resolverContasDaRegra } from "../regras.ts";
import { esquecerPainel } from "../painel.ts";
import { registrarEscrita, registrarLeitura, respostaJson } from "../respostas.ts";
import { analisarLegenda, LIMITES, type AnaliseDaLegenda } from "../validacao-midia.ts";
import {
  cancelarNoWorker,
  agendadoComo,
  comArtigo,
  conferirWorkerDaConta,
  type CorpoDeAgendamento,
  criarAgendamento,
  ehArquivoLocal,
  FRASE_SEM_UPLOADCARE_PARA_AGENDAR,
  fraseDoAgendado,
  fraseSemWorker,
  lerAgendamento,
  lerQuando,
  listarAgendamentos,
  opcoesDoWorker,
  pedidoParaOWorker,
  reagendarNoWorker,
  tipoEmTexto,
  workerParaAgendar,
} from "../agendamento.ts";
import { AVISO_DE_TAMANHO, nomeDaConta, PreviaIdSchema, pertoDoLimite } from "./comum.ts";
import {
  avisoDeLink,
  conferirComuns,
  conferirMarcacoes,
  detalhesDaLegenda,
  edicaoDaLegenda,
  formularioDaPublicacao,
  ItemDoCarrossel,
  linhasDeAviso,
  linhasDeExtrasDoFormulario,
  linhasDeLocalEColaboradores,
  MarcacaoDeVideo,
  miniaturasDe,
  prepararItem,
  recusar,
  visualDaPublicacao,
  type ItemPreparado,
} from "./publicacao.ts";

// ---------------------------------------------------------------- entradas

const Enquete = z
  .strictObject({ opcoes: z.array(z.string()).describe("De 2 a 4 opções, de 1 a 25 caracteres cada (emoji conta como um)"), duracao_estendida: z.boolean().optional().describe("true dá à votação uma duração estendida") })
  .describe("Opcional: enquete na legenda (a legenda é a pergunta e é obrigatória). Não vale junto de `pergunta_nos_comentarios`. A doc da Meta lista este recurso só para o login com Facebook: neste login a Meta pode recusar na hora de publicar (o motivo aparece em ig_listar_agendados)");

const IdDoAgendamento = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "O id do agendamento tem só letras, números, hífen e sublinhado");

const EntradaAgendar = z.strictObject({
  previa_id: PreviaIdSchema,
  tipo: z.enum(["post", "carrossel", "reels", "story"]).describe("O que agendar: post (UMA foto no feed), carrossel (2 a 20 itens), reels ou story. Cada tipo tem os seus campos, os mesmos de ig_publicar_post, ig_publicar_carrossel, ig_publicar_reels e ig_publicar_story"),
  quando: z
    .string()
    .min(10)
    .max(40)
    .describe('Quando publicar, em ISO, no relógio do computador do dono: 2026-12-11T19:00. Converta frases como "amanhã às 19h" ou "sexta de manhã" para esse formato antes de chamar. Com fuso (2026-12-11T19:00:00-03:00) vale o fuso dito. De 5 minutos a 1 ano daqui'),
  imagem: z.string().min(1).max(2048).optional().describe("Só post: caminho de um JPEG neste Mac (ex.: ~/Fotos/post.jpg) ou URL https de um JPEG"),
  texto_alternativo: z.string().max(1000).optional().describe("Só post: texto alternativo da imagem (até 1.000 caracteres)"),
  itens: z.array(ItemDoCarrossel).min(1).max(100).optional().describe("Só carrossel: de 2 a 20 itens, na ordem (foto JPEG ou vídeo MP4/MOV, arquivo do computador ou URL https)"),
  video: z.string().min(1).max(2048).optional().describe("Só reels: caminho de um vídeo MP4 ou MOV neste Mac, ou URL https. Do computador, até 100 MB para agendar (acima disso, ponha o vídeo num endereço https)"),
  capa: z.string().min(1).max(2048).optional().describe("Só reels: capa em JPEG (caminho ou URL https). Use capa OU capa_ms"),
  capa_ms: z.number().int().min(0).max(900_000).optional().describe("Só reels: instante do vídeo, em milissegundos, para usar como capa"),
  mostrar_no_feed: z.boolean().optional().describe("Só reels: também aparece na grade do perfil e no feed (padrão true)"),
  nome_do_audio: z.string().min(1).max(100).optional().describe("Só reels: nome do áudio original"),
  midia: z.string().min(1).max(2048).optional().describe("Só story: caminho de um JPEG ou vídeo MP4/MOV neste Mac, ou URL https"),
  tipo_da_midia: z.enum(["imagem", "video"]).optional().describe("Só story, e só para URL: o tipo do arquivo (arquivo local é reconhecido pelos bytes)"),
  legenda: z.string().max(20_000).optional().describe("Legenda do post, carrossel ou Reels (até 2.200 caracteres, 30 hashtags e 20 menções). Story não tem legenda"),
  marcacoes: z.array(MarcacaoDeVideo).max(20).optional().describe("Post, Reels e story: pessoas marcadas (em foto, informe x e y)"),
  local_id: z.string().optional().describe("Post, carrossel e Reels: ID numérico do local"),
  colaboradores: z.array(z.string().min(1).max(40)).max(3).optional().describe("Post, carrossel e Reels: até 3 contas convidadas como colaboradoras"),
  feito_com_ia: z.boolean().optional().describe("Só post: true marca como feito com IA"),
  enquete: Enquete.optional(),
  pergunta_nos_comentarios: z.boolean().optional().describe("Opcional: true transforma a legenda numa pergunta que a pessoa responde nos comentários (a legenda é obrigatória). Não vale junto de `enquete`"),
});

type Entrada = z.infer<typeof EntradaAgendar>;

const CAMPOS_DE_CADA_TIPO: Record<Entrada["tipo"], readonly string[]> = {
  post: ["imagem", "texto_alternativo", "legenda", "marcacoes", "local_id", "colaboradores", "feito_com_ia", "enquete", "pergunta_nos_comentarios"],
  carrossel: ["itens", "legenda", "local_id", "colaboradores", "enquete", "pergunta_nos_comentarios"],
  reels: ["video", "capa", "capa_ms", "mostrar_no_feed", "nome_do_audio", "legenda", "marcacoes", "local_id", "colaboradores", "enquete", "pergunta_nos_comentarios"],
  story: ["midia", "tipo_da_midia", "marcacoes"],
};
const CAMPO_PRINCIPAL: Record<Entrada["tipo"], string> = { post: "imagem", carrossel: "itens", reels: "video", story: "midia" };
const NOME_DO_TIPO: Record<Entrada["tipo"], string> = { post: "o post", carrossel: "o carrossel", reels: "o Reels", story: "o story" };

// ---------------------------------------------------------------- o preparo

interface Preparado {
  corpo: CorpoDePublicacao;
  preparados: ItemPreparado[];
  capa?: ItemPreparado | undefined;
  legenda: AnaliseDaLegenda;
  /** Duração do vídeo de Reels ou story, quando o ffprobe a leu (só a prévia visual a mostra). */
  segundos?: number | undefined;
}

/** Confere tudo no Mac, como `ig_publicar_*` (a mesma validação de foto, vídeo, legenda, marcação, local e complemento). Lança a lista de erros. */
async function prepararParaAgendar(ctx: Contexto, a: Entrada): Promise<Preparado> {
  const erros: string[] = [];
  const dados = a as Record<string, unknown>;
  const permitidos = new Set(CAMPOS_DE_CADA_TIPO[a.tipo]);
  const sobrando = Object.keys(dados).filter((k) => !["tipo", "quando", "conta"].includes(k) && dados[k] !== undefined && !permitidos.has(k));
  if (sobrando.length > 0) erros.push(`${NOME_DO_TIPO[a.tipo][0]!.toUpperCase()}${NOME_DO_TIPO[a.tipo].slice(1)} não usa ${sobrando.map((k) => `\`${k}\``).join(", ")}. Os campos de cada tipo são os de ig_publicar_${a.tipo === "post" ? "post" : a.tipo}.`);
  if (dados[CAMPO_PRINCIPAL[a.tipo]] === undefined) erros.push(`Falta \`${CAMPO_PRINCIPAL[a.tipo]}\`: ${a.tipo === "post" ? "a foto" : a.tipo === "carrossel" ? "a lista de itens" : a.tipo === "reels" ? "o vídeo" : "a foto ou o vídeo"} do ${a.tipo === "post" ? "post" : a.tipo}.`);
  if (erros.length > 0) recusar(erros);

  const legenda = analisarLegenda(a.legenda);
  erros.push(...legenda.erros);
  const comuns = conferirComuns(a.local_id, a.colaboradores);
  erros.push(...comuns.erros);
  const complemento = conferirComplemento(a, a.legenda);
  erros.push(...complemento.erros);
  const marcacoes = conferirMarcacoes(a.marcacoes, erros);
  if (a.tipo === "post") for (const m of a.marcacoes ?? []) if (m.x === undefined || m.y === undefined) erros.push(`Marcação de @${m.usuario}: em foto, informe x e y (a posição de 0 a 1).`);

  let preparados: ItemPreparado[] = [];
  let capa: ItemPreparado | undefined;
  if (a.tipo === "post") {
    preparados = [await prepararItem(ctx, a.imagem!, "Imagem", { permiteVideo: false, alt: a.texto_alternativo })];
  } else if (a.tipo === "carrossel") {
    const itens = a.itens!;
    if (itens.length < 2 || itens.length > 20) erros.push(`Carrossel aceita de 2 a 20 itens (recebi ${itens.length}).`);
    else for (const [i, e] of itens.entries()) preparados.push(await prepararItem(ctx, e.arquivo, `Item ${i + 1}`, { permiteVideo: true, tipoDaUrl: e.tipo, alt: e.texto_alternativo }));
  } else if (a.tipo === "reels") {
    if (a.capa !== undefined && a.capa_ms !== undefined) erros.push("Use capa OU capa_ms, não os dois.");
    preparados = [await prepararItem(ctx, a.video!, "Vídeo", { permiteVideo: true, permiteImagem: false, tipoDaUrl: "video", usoDoVideo: "reels" })];
    if (a.capa !== undefined) capa = await prepararItem(ctx, a.capa, "Capa", { permiteVideo: false, tipoDaUrl: "imagem", imagem: "simples" });
  } else {
    preparados = [await prepararItem(ctx, a.midia!, "Mídia", { permiteVideo: true, tipoDaUrl: a.tipo_da_midia, usoDoVideo: "story", imagem: "simples", proporcaoEsperada: 9 / 16 })];
  }
  for (const p of preparados) erros.push(...p.erros);
  if (capa) erros.push(...capa.erros);
  if (a.tipo !== "story" && erros.length === 0 && a.legenda !== undefined && a.legenda.trim() === "") erros.push("A legenda está vazia: tire o campo ou escreva a legenda.");
  // O Worker só enxerga endereços: o vídeo do computador sobe pelo Uploadcare, que recebe até 100 MB de uma vez.
  for (const p of preparados) if (p.item.tipo === "VIDEO" && ehArquivoLocal(p.item) && (p.item.bytes ?? 0) > LIMITE_DO_VIDEO_HOSPEDADO_BYTES) erros.push(`${p.item.nome}: para agendar, o vídeo do computador vai até 100 MB. Ponha o vídeo num endereço https e agende com o endereço, ou publique agora com ig_publicar_${a.tipo === "carrossel" ? "carrossel" : a.tipo}.`);
  if (erros.length > 0) recusar(erros);
  // A chave do Uploadcare: precisa para qualquer arquivo do computador (foto, vídeo ou capa).
  if ((preparados.some((p) => ehArquivoLocal(p.item)) || (capa !== undefined && ehArquivoLocal(capa.item))) && !ctx.hospedagem) recusar([FRASE_SEM_UPLOADCARE_PARA_AGENDAR]);

  const corpo: CorpoDePublicacao = {
    tipo: a.tipo,
    itens: preparados.map((p) => p.item),
    ...(a.tipo !== "story" && a.legenda ? { legenda: a.legenda } : {}),
    ...(a.tipo === "reels" && capa ? { capa: capa.item } : {}),
    ...(a.tipo === "reels" && a.capa_ms !== undefined ? { capa_ms: a.capa_ms } : {}),
    ...(a.tipo === "reels" ? { mostrar_no_feed: a.mostrar_no_feed !== false } : {}),
    ...(a.tipo === "reels" && a.nome_do_audio ? { nome_do_audio: a.nome_do_audio } : {}),
    ...(a.tipo !== "story" && comuns.local_id ? { local_id: comuns.local_id } : {}),
    ...(a.tipo !== "story" && comuns.colaboradores ? { colaboradores: comuns.colaboradores } : {}),
    ...(complemento.complemento ? { complemento: complemento.complemento } : {}),
    ...(marcacoes.length > 0 ? { marcacoes } : {}),
    ...(a.tipo === "post" && a.feito_com_ia ? { feito_com_ia: true } : {}),
  };
  const comVideo = preparados.find((p) => p.segundos !== undefined);
  return { corpo, preparados, capa, legenda, segundos: comVideo?.segundos };
}

/** Os avisos que mudam a decisão: mídia por link, legenda que o Instagram cortaria, texto perto do limite. */
function avisosDoAgendamento(p: Preparado, corpo: CorpoDePublicacao): string[] {
  const deItem = corpo.itens.length > 1;
  const porItem = (pp: ItemPreparado, i: number): string[] => (pp.item.origem === "url" ? [avisoDeLink(pp.item, deItem ? `do item ${i + 1}` : undefined)] : pp.avisos);
  return [
    ...p.preparados.flatMap(porItem),
    ...(p.capa ? (p.capa.item.origem === "url" ? ["A capa vem de um link e não foi conferida."] : p.capa.avisos) : []),
    ...(p.legenda.hashtags > LIMITES.hashtagsDoApp && p.legenda.hashtags <= LIMITES.hashtagsMaximo ? [`A legenda tem ${p.legenda.hashtags} hashtags; o Instagram limita o app a ${LIMITES.hashtagsDoApp}.`] : []),
    ...(corpo.legenda && pertoDoLimite(p.legenda.caracteres, LIMITES.legendaCaracteres) ? [AVISO_DE_TAMANHO] : []),
  ];
}

/** "foto no feed: foto.jpg", "carrossel com 3 itens: a, b e c", "Reels: video.mp4 (30 s)" ou "story: foto.jpg". */
function oQueVai(c: CorpoDePublicacao, segundos?: number): string {
  const nomes = c.itens.map((i) => i.nome);
  if (c.tipo === "carrossel") return `carrossel com ${c.itens.length} itens: ${nomes.slice(0, 3).join(", ")}${nomes.length > 3 ? ` e mais ${nomes.length - 3}` : ""}`;
  if (c.tipo === "reels") return `Reels: ${nomes[0]}${segundos !== undefined ? ` (${Math.round(segundos)} s)` : ""}`;
  return `${c.tipo === "post" ? "foto no feed" : "story"}: ${nomes[0]}`;
}

/** A conferência de que o arquivo do computador é o mesmo da prévia (o dono pode ter trocado o arquivo enquanto o formulário estava aberto). */
async function conferirArquivo(item: ItemDePublicacao): Promise<void> {
  if (!ehArquivoLocal(item)) return;
  try {
    await stat(item.caminho!);
    if ((await sha256DoArquivo(item.caminho!)) === item.sha256) return;
  } catch {
    // some ou mudou: a mesma frase
  }
  throw new Error(`O arquivo ${item.nome} mudou depois da prévia. Nada foi agendado; peça de novo.`);
}

// ---------------------------------------------------------------- registro das ferramentas

const AgendadoSchema = z.object({
  id: z.string().describe("O id do agendamento (para ig_reagendar e ig_cancelar_agendado)"),
  conta: z.string().describe("A conta (@) do agendamento"),
  cliente: z.string().optional().describe("O cliente da conta, quando o dono deu um nome"),
  tipo: z.enum(["post", "carrossel", "reels", "story"]),
  itens: z.number().int().describe("Quantas fotos ou vídeos"),
  legenda: z.string().nullable().describe("O começo da legenda (até 200 caracteres)"),
  quando: z.string().describe("Quando sai (ISO UTC); mostre ao dono o `quando_local`"),
  estado: z.enum(["agendado", "publicando", "publicado", "falhou"]),
  tentativa: z.number().int().optional().describe("Só em quem já falhou e vai tentar de novo (`agendado` ou `publicando`): quantas tentativas deram errado (o Worker tenta 3 vezes); o último motivo vem em `motivo`"),
  motivo: z.string().optional().describe("Em `falhou` (e em quem vai tentar de novo): por que não saiu"),
  permalink: z.string().optional().describe("Em `publicado`: o link da publicação"),
  publicado_em: z.string().optional().describe("Em `publicado`: quando saiu (ISO UTC)"),
  frase: z.string().describe("Uma linha pronta: horário, conta, o que é, legenda e estado"),
});

export function registrarAgendamento(server: McpServer, base: Contexto): void {
  // ================== agendar ==================
  registrarEscrita(
    server,
    "ig_agendar",
    { destrutiva: false, idempotente: false },
    {
      title: "Agendar uma publicação",
      description:
        "Agenda um post (uma foto), carrossel, Reels ou story para uma data e hora, e o Worker do webhook com fila publica na hora marcada, MESMO COM O COMPUTADOR DESLIGADO. Os campos são os de ig_publicar_post, ig_publicar_carrossel, ig_publicar_reels e ig_publicar_story (`tipo` diz qual), mais `quando` (ISO, no relógio do computador do dono; converta \"amanhã às 19h\" antes) e `conta`. " +
        "Valida a mídia e a legenda no Mac como as ferramentas de publicar e abre o formulário do app (na aba Code) com a conta e o cliente, a mídia, a legenda e o horário (\"qui 11/12 às 19:00 (São Paulo)\"), depois de ig_previa (tipo agendamento, com os mesmos dados), que mostra a prévia visual no navegador do Claude. Passe o `previa_id` que ela devolveu. SÓ depois do sim do dono o arquivo do computador sobe para o Uploadcare (fica guardado até publicar; precisa da chave pública dele) e o pedido vai ao Worker. Na hora de publicar, nada é perguntado. " +
        "O Worker tenta 3 vezes (a cada 5 minutos) se algo falhar e marca \"falhou\" com o motivo; se a hora passar de 1 hora sem ele conseguir publicar (Worker fora do ar), NÃO publica sozinho. Respeita 100 posts por 24 h por conta. Vídeo do computador, até 100 MB (acima, use endereço https). " +
        "Antes de agendar, leia a ficha da conta (ig_ficha). Só existe na aba Code: na conversa comum não aparece e responde \"Bloqueado\". Sem o Worker ligado, a ferramenta diz em uma frase como ligar (a skill instagram-app-meta ensina). Mudar ou cancelar depois: ig_reagendar e ig_cancelar_agendado. Ver a lista: ig_listar_agendados.",
      inputSchema: EntradaAgendar,
    },
    async (a, mcp, escrever, ctx) => {
      // Primeiro o que não custa nada: o Worker, o horário e a mídia. Nenhum arquivo sobe antes do sim do dono.
      const web = await workerParaAgendar(ctx, true);
      await conferirWorkerDaConta(ctx, web, ctx.config.contaId, opcoesDoWorker(ctx, mcp.mcpReq.signal));
      const quando = lerQuando(a.quando, (ctx.agora ?? Date.now)());
      const fuso = fusoDaMaquina();
      const prep = await prepararParaAgendar(ctx, a);
      const corpo: CorpoDeAgendamento = { ...prep.corpo, quando, fuso };

      const quandoTexto = formatarLongaComFuso(quando);
      const nome = nomeDaConta(ctx);
      const { miniaturas } = await miniaturasDe(ctx, [...prep.preparados, ...(prep.capa ? [prep.capa] : [])]);

      const montarPrevia = (c0: CorpoDePublicacao): Previa => {
        const c = c0 as CorpoDeAgendamento;
        const analise = analisarLegenda(c.legenda);
        return {
          titulo: `Agendar ${oQueVai(c, prep.segundos).split(":")[0]} em ${nome} para ${quandoTexto}`,
          conta: nome,
          alvo: `${c.tipo === "reels" ? "Reels" : c.tipo === "story" ? "story" : "feed"} de ${nome}`,
          registro: `agendou ${oQueVai(c, prep.segundos).split(":")[0]} de ${nome} para ${quandoTexto}`,
          ...(c.legenda ? { texto: c.legenda } : {}),
          detalhes: [`Sai ${quandoTexto}`, ...prep.preparados.map((p) => p.detalhe), ...detalhesDaLegenda(analise, c.legenda), ...linhasDeLocalEColaboradores(c), ...prep.preparados.flatMap((p) => linhasDeAviso(p.avisos))],
          botao: "Agendar",
          formulario: formularioDaAgendamento(c, quandoTexto, avisosDoAgendamento({ ...prep, legenda: analise }, c), prep.segundos),
          visual: { ...visualDaPublicacao(ctx, c.tipo, c, prep.segundos), quando: quandoTexto },
          ...(miniaturas.length > 0 ? { miniaturas } : {}),
        };
      };

      const daLegenda = edicaoDaLegenda(corpo);
      const edicao: EdicaoDeTexto<CorpoDePublicacao> | undefined = daLegenda && { ...daLegenda, comTexto: (novo) => ({ ...daLegenda.comTexto(novo), quando, fuso }) as CorpoDeAgendamento };
      return escrever(
        "ig_agendar",
        corpo as CorpoDePublicacao,
        montarPrevia,
        async (c0) => {
          const c = c0 as CorpoDeAgendamento;
          const w = await workerParaAgendar(ctx, true);
          // Confere de novo que os arquivos são os da prévia e só então sobe (arquivo guardado para sempre: o Worker publica depois).
          for (const item of [...c.itens, ...(c.capa ? [c.capa] : [])]) await conferirArquivo(item);
          const hospedar = async (item: ItemDePublicacao): Promise<string> => {
            if (!ehArquivoLocal(item)) return item.url!;
            if (!ctx.hospedagem) throw new Error(FRASE_SEM_UPLOADCARE_PARA_AGENDAR);
            return (await ctx.hospedagem.enviar(item.caminho!, { aceitaVideo: true, armazenar: true })).url;
          };
          const urls: string[] = [];
          for (const item of c.itens) urls.push(await hospedar(item));
          const urlDaCapa = c.capa ? await hospedar(c.capa) : undefined;
          // O @ que o Worker guarda é só para a lista dele; a conta é o ID.
          const agendado = await criarAgendamento(w, { conta: ctx.config.contaId, arroba: ctx.conta.arroba ?? null, quando: c.quando, fuso: c.fuso, pedido: pedidoParaOWorker(c, urls, urlDaCapa) }, opcoesDoWorker(ctx));
          esquecerPainel(base); // o painel guardado por 5 minutos não conhece este agendado
          return {
            agendado: true,
            id: agendado.id,
            tipo: agendado.tipo,
            quando: agendado.quando,
            estado: "agendado",
            frase: `Agendado: ${tipoEmTexto(agendado)} de ${nome} para ${formatarLongaComFuso(agendado.quando)}. O Worker publica sozinho nessa hora.`,
          };
        },
        edicao,
      );
    },
    // Sem Worker, recusa na hora: o dono não responde "Em qual conta?" à toa.
    async (ctx) => {
      await workerParaAgendar(ctx, true);
    },
  );

  // ================== listar ==================
  registrarLeitura(
    server,
    "ig_listar_agendados",
    {
      title: "Listar os posts agendados",
      description:
        "Lista os posts agendados no Worker do webhook com fila: o que ainda vai sair (`agendado`, e `publicando` enquanto a Meta processa), o que já saiu (`publicado`, com o link) e o que não saiu (`falhou`, com o motivo, por exemplo \"passou da hora\"). Cada item traz o `id` (para ig_reagendar e ig_cancelar_agendado), a conta, o tipo, o começo da legenda, o horário (mostre o `quando_local`) e uma `frase` pronta. " +
        "Com `conta` (o @, o ID ou o nome do cliente), só os dessa conta ou desse cliente; sem ela, os de todas. `estado` filtra (padrão: todos). Quem saiu ou falhou fica na lista por 30 dias. Leitura livre, sem formulário. " +
        'Sem o Worker ligado, devolve `configurado: false` e como ligar. Exemplos: "o que tenho agendado?", "o post da loja saiu?", "algum agendamento falhou?".',
      inputSchema: z.strictObject({
        conta: z.string().max(100).optional().describe("Opcional: o @, o ID ou o nome do cliente. Sem ela, todas as contas"),
        estado: z.enum(["todos", "agendado", "publicado", "falhou"]).optional().describe("Opcional: só os que ainda vão sair (`agendado`), só os que saíram (`publicado`) ou só os que falharam (`falhou`). Padrão: todos"),
      }),
      outputSchema: z.object({
        configurado: z.boolean(),
        agendados: z.array(AgendadoSchema),
        total: z.number().int(),
        resumo: z.string().optional().describe("Quantos de cada estado, em uma linha"),
        aviso: z.string().optional(),
      }),
    },
    async (args, mcp, ctx) => {
      const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
      if (web.estado !== "ok") return respostaJson({ configurado: false, agendados: [], total: 0, aviso: fraseSemWorker(web) });
      await ctx.contas.esperar();
      const contas = args.conta !== undefined && args.conta.trim() !== "" ? (await resolverContasDaRegra(ctx, [args.conta])).map((c) => c.id) : undefined;
      const estado = args.estado ?? "todos";
      const todos = await listarAgendamentos(web, estado === "todos" ? {} : { estado: estado === "agendado" ? "ativos" : estado }, opcoesDoWorker(ctx, mcp.mcpReq.signal));
      const lista = contas ? todos.filter((a) => contas.includes(a.conta)) : todos;
      const itens = lista.map((a) => {
        const dela = ctx.contas.contas.find((c) => c.id === a.conta);
        const cliente = dela ? ctx.contas.clienteDaConta(dela) : null;
        return {
          id: a.id,
          conta: contasEmTexto(ctx, [a.conta]),
          ...(cliente ? { cliente } : {}),
          tipo: a.tipo,
          itens: a.itens,
          legenda: a.legenda,
          quando: a.quando,
          estado: a.estado === "processando" ? ("publicando" as const) : a.estado,
          ...((a.estado === "agendado" || a.estado === "processando") && a.tentativas > 0 ? { tentativa: a.tentativas } : {}),
          ...(a.motivo ? { motivo: a.motivo } : {}),
          ...(a.permalink ? { permalink: a.permalink } : {}),
          ...(a.publicado_em ? { publicado_em: a.publicado_em } : {}),
          frase: fraseDoAgendado(ctx, a),
        };
      });
      const conta = (e: string): number => itens.filter((i) => i.estado === e).length;
      const partes = [conta("agendado") + conta("publicando") > 0 ? `${conta("agendado") + conta("publicando")} agendado${conta("agendado") + conta("publicando") === 1 ? "" : "s"}` : "", conta("publicado") > 0 ? `${conta("publicado")} publicado${conta("publicado") === 1 ? "" : "s"}` : "", conta("falhou") > 0 ? `${conta("falhou")} falhou` : ""].filter(Boolean);
      const avisos = [...(itens.length === 0 ? ["Nenhum post agendado."] : []), ...[await avisoDaVersaoDoWorker(web, opcoesDoWorker(ctx, mcp.mcpReq.signal))].filter((a): a is string => a !== null)];
      return respostaJson({
        configurado: true,
        agendados: itens,
        total: itens.length,
        ...(partes.length > 0 ? { resumo: partes.join(" · ") } : {}),
        ...(avisos.length > 0 ? { aviso: avisos.join(" ") } : {}),
      });
    },
  );

  // ================== reagendar ==================
  registrarEscrita(
    server,
    "ig_reagendar",
    { destrutiva: false, idempotente: true },
    {
      title: "Mudar o horário ou a legenda de um post agendado",
      description:
        "Muda o horário (`quando`, ISO no relógio do computador do dono) e/ou a legenda (`legenda`) de um post que ainda não saiu (veja os ids com ig_listar_agendados). Serve também para dar outra chance a um que falhou (\"passou da hora\", por exemplo): diga o novo horário. Só a legenda e o horário mudam; para trocar a mídia, cancele e agende de novo. " +
        "Pede o sim do dono no formulário do app (na aba Code) e SÓ muda depois dele. Não dá para mudar um post que já saiu ou que está sendo publicado agora. Sem o Worker ligado, diz em uma frase como ligar.",
      inputSchema: z.strictObject({
        id: IdDoAgendamento.describe("O id do agendamento (ig_listar_agendados mostra)"),
        quando: z.string().min(10).max(40).optional().describe("O novo horário, em ISO, no relógio do computador do dono (2026-12-12T10:00). De 5 minutos a 1 ano daqui"),
        legenda: z.string().min(1).max(20_000).optional().describe("A nova legenda (até 2.200 caracteres, 30 hashtags e 20 menções); substitui a de antes"),
      }),
    },
    async ({ id, quando: quandoTexto, legenda }, mcp, escrever, ctx) => {
      const web = await workerParaAgendar(ctx, true);
      if (quandoTexto === undefined && legenda === undefined) throw new Error("Diga o novo horário (`quando`) e/ou a nova legenda (`legenda`). Nada foi alterado.");
      const atual = await lerAgendamento(web, id, opcoesDoWorker(ctx, mcp.mcpReq.signal));
      if (atual.estado === "publicado") throw new Error("Esse post já foi publicado: não dá para reagendar. Nada foi alterado.");
      if (atual.estado === "processando") throw new Error("Esse post está sendo publicado agora: espere terminar. Nada foi alterado.");
      if (atual.estado === "falhou" && quandoTexto === undefined) throw new Error("Esse post falhou: para tentar de novo, diga o novo horário (`quando`). Nada foi alterado.");
      const quando = quandoTexto !== undefined ? lerQuando(quandoTexto, (ctx.agora ?? Date.now)()) : undefined;
      if (legenda !== undefined) {
        if (atual.tipo === "story") throw new Error("Story não tem legenda. Nada foi alterado.");
        const analise = analisarLegenda(legenda);
        if (analise.erros.length > 0) throw new Error(`${analise.erros.join(" ")} Nada foi alterado.`);
      }
      const { ctx: ctxDela, dela, identificacao } = await contaDoAgendamento(ctx, atual.conta);
      const escreverDela = escrever.comContexto?.(ctxDela) ?? escrever;
      const antes = formatarLonga(atual.quando);
      const corpo = { id, ...(quando !== undefined ? { quando } : {}), ...(legenda !== undefined ? { legenda } : {}) };
      const linhas = [quando !== undefined ? `Horário: de ${antes} para ${formatarLongaComFuso(quando)}` : `Horário: continua ${formatarLongaComFuso(atual.quando)}`, ...(legenda !== undefined ? ["Legenda: a nova está no campo abaixo (pode editar)"] : [])];
      const montarPrevia = (c: typeof corpo): Previa => ({
        titulo: `Mudar ${comArtigo(atual)} de ${dela}`,
        conta: dela,
        alvo: `agendamento de ${dela}`,
        registro: `mudou ${comArtigo(atual)} ${agendadoComo(atual)} de ${dela} (${[quando !== undefined ? "horário" : "", legenda !== undefined ? "legenda" : ""].filter(Boolean).join(" e ")})`,
        ...(c.legenda !== undefined ? { texto: c.legenda } : {}),
        botao: "Mudar",
        formulario: {
          blocos: [[`Mudar ${comArtigo(atual)} de ${dela}.`], linhas],
          ...(atual.estado === "falhou" ? { avisos: [`O horário anterior falhou (${atual.motivo ?? "sem motivo"}): com o novo, o Worker tenta de novo.`] } : {}),
          campo: legenda !== undefined ? "Legenda" : "Mudar agendamento",
        },
      });
      const edicao: EdicaoDeTexto<typeof corpo> | undefined =
        legenda === undefined
          ? undefined
          : {
              limite: LIMITES.legendaCaracteres,
              unidade: "caracteres",
              comTexto: (novo) => {
                if (novo.trim() === "") throw new Error("A legenda está vazia. Para tirar a legenda, cancele e agende de novo.");
                const analise = analisarLegenda(novo);
                if (analise.erros.length > 0) throw new Error(`${analise.erros.join(" ")} Nada foi alterado.`);
                return { ...corpo, legenda: novo };
              },
            };
      return escreverDela("ig_reagendar", corpo, montarPrevia, async (c) => {
        const w = await workerParaAgendar(ctx, true);
        const novo = await reagendarNoWorker(w, c.id, { ...(c.quando !== undefined ? { quando: c.quando, fuso: fusoDaMaquina() } : {}), ...(c.legenda !== undefined ? { legenda: c.legenda } : {}) }, opcoesDoWorker(ctx));
        esquecerPainel(base);
        return { reagendado: true, id: novo.id, ...identificacao, quando: novo.quando, estado: "agendado", frase: `Reagendado: ${tipoEmTexto(novo)} de ${dela}, agora para ${formatarLongaComFuso(novo.quando)}.` };
      }, edicao);
    },
  );

  // ================== cancelar ==================
  registrarEscrita(
    server,
    "ig_cancelar_agendado",
    { destrutiva: true, idempotente: true },
    {
      title: "Cancelar um post agendado",
      description:
        "Cancela um post agendado que ainda não saiu (veja os ids com ig_listar_agendados): ele some do Worker e não será publicado. Não tem volta: para o mesmo post, é preciso agendar de novo. Não cancela um post que já saiu nem um que está sendo publicado agora (o Instagram não deixa apagar post publicado por aqui). " +
        "Pede o sim do dono no formulário do app (a caixa começa desmarcada) e SÓ cancela depois dele. Sem o Worker ligado, diz em uma frase como ligar.",
      inputSchema: z.strictObject({ id: IdDoAgendamento.describe("O id do agendamento (ig_listar_agendados mostra)") }),
    },
    async ({ id }, mcp, escrever, ctx) => {
      const web = await workerParaAgendar(ctx, true);
      const atual = await lerAgendamento(web, id, opcoesDoWorker(ctx, mcp.mcpReq.signal));
      if (atual.estado === "publicado") throw new Error("Esse post já foi publicado: o Instagram não deixa apagar por aqui. Apague pelo app do Instagram. Nada foi alterado.");
      if (atual.estado === "processando") throw new Error("Esse post está sendo publicado agora: não dá mais para cancelar. Nada foi alterado.");
      const { ctx: ctxDela, dela, identificacao } = await contaDoAgendamento(ctx, atual.conta);
      const escreverDela = escrever.comContexto?.(ctxDela) ?? escrever;
      const quando = formatarLongaComFuso(atual.quando);
      const montarPrevia = (): Previa => ({
        titulo: `Cancelar ${comArtigo(atual)} ${agendadoComo(atual)} de ${dela}`,
        conta: dela,
        alvo: `agendamento de ${dela}`,
        registro: `cancelou ${comArtigo(atual)} ${agendadoComo(atual)} de ${dela} para ${quando}`,
        botao: "Cancelar o post",
        irreversivel: true,
        formulario: {
          blocos: [[`Cancelar ${comArtigo(atual)} de ${dela}.`, `Horário: ${quando}`, ...(atual.legenda ? [`Legenda: "${atual.legenda.replace(/\s+/g, " ").slice(0, 80)}${[...atual.legenda].length > 80 ? "…" : ""}"`] : []), "Não será publicado. Para o mesmo post, é preciso agendar de novo."]],
          campo: "Cancelar o agendamento",
        },
      });
      return escreverDela("ig_cancelar_agendado", { id }, montarPrevia, async (c) => {
        const w = await workerParaAgendar(ctx, true);
        await cancelarNoWorker(w, c.id, opcoesDoWorker(ctx));
        esquecerPainel(base);
        return { cancelado: true, id: c.id, ...identificacao, frase: `Cancelado: ${tipoEmTexto(atual)} de ${dela} que estava ${agendadoComo(atual)} para ${quando}.` };
      });
    },
  );
}

/**
 * A conta de um agendamento já lido: espera a descoberta, mostra "@conta (Cliente)" e entrega o Contexto dela (o formulário abre com
 * "No @conta (Cliente): "). Conta fora da lista (token que falhou): o ID, sem prefixo.
 */
async function contaDoAgendamento(ctx: Contexto, contaId: string) {
  await ctx.contas.esperar();
  const c = ctx.contas.contas.find((x) => x.id === contaId);
  if (!c) return { ctx, dela: contasEmTexto(ctx, [contaId]), identificacao: { conta: contaId } as { conta: string; cliente?: string } };
  const cliente = ctx.contas.clienteDaConta(c);
  return { ctx: derivarContexto(ctx, c), dela: rotuloDaConta(ctx.contas, c), identificacao: { conta: contasEmTexto(ctx, [contaId]), ...(cliente ? { cliente } : {}) } as { conta: string; cliente?: string } };
}

/** O formulário de agendar: o que vai e quando, o aviso de que sai sozinho, as marcações, e os avisos que mudam a decisão. */
function formularioDaAgendamento(c: CorpoDeAgendamento, quando: string, avisos: string[], segundos?: number) {
  const f = formularioDaPublicacao(`Agendar ${oQueVai(c, segundos)}.`, c, avisos, c.tipo !== "story" && c.legenda !== undefined);
  return {
    ...f,
    blocos: [[`Agendar ${oQueVai(c, segundos)} para ${quando}.`], ["O Worker publica sozinho nessa hora, mesmo com o computador desligado. Dá para mudar o horário ou cancelar antes.", ...linhasDeExtrasDoFormulario(c)]],
  };
}
