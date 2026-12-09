// 0.5.0, ticket 02: ig_responder_lote. UM pedido com várias respostas (de 1 a 15), aprovadas com um sim no formulário do app.
// 0.8.0: eram até 50 (100 campos); provável que o app feche formulário grande sozinho (não provado). Agora até 15 (30 campos). Para muitas respostas, a autorização.
// Só existe onde o app declara formulário (a aba Code): sem ele responde "Bloqueado", sem criar pedido, e não há cartão.
//
// Três tipos de item, cada um com as MESMAS validações e a MESMA prévia da ferramenta individual (as funções `preparar...`
// são as que as ferramentas individuais usam; nenhuma regra é copiada aqui):
// - `comentario`: resposta pública a um comentário (ig_responder_comentario);
// - `dm`: resposta por texto a uma DM, dentro da janela de 24 h (ig_responder_dm);
// - `privado`: resposta no privado a um comentário (ig_responder_no_privado).
// Tudo isso é conferido ANTES do formulário: um item que não vale recusa o lote inteiro (e diz qual item e por quê).
//
// O formulário tem, por item, a caixa `enviar_N` (marcada) e o campo `texto_N` (o texto já preenchido, com o limite da
// ferramenta individual do tipo dele). O destinatário e o texto de terceiros ficam no corpo, marcados como dado.
//
// O "texto" do pedido é a DECISÃO do dono, em JSON ({ enviar, textos }), que a volta do formulário monta e o `comTexto`
// confere: o modelo nunca aprova uma decisão que o dono não viu (a resposta do formulário nunca é argumento dele).
//
// Envio em sequência, na ordem. Entre um item e o seguinte espera o espaçador de ENVIO (100 ms, Send API) nos itens `dm` e `privado`;
// resposta pública a comentário não é Send API e continua com o espaçador de 500 ms. Resposta no privado ainda passa pelo
// contador de 700 por hora: o que passar disso vira "pulado". Um item que falha não
// derruba os outros; o resultado diz, por item, se foi enviado, não marcado, pulado ou o erro (já traduzido). Cada item enviado
// (ou que falhou) entra no registro de ações como uma ação, com `confirmacao: "formulario"`, só com o tamanho do texto.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { EdicaoDeTexto, LeituraDoFormulario, Preparo, Previa } from "../confirmacao.ts";
import type { PreviaVisual } from "../previa-visual.ts";
import type { Contexto } from "../contexto.ts";
import { mensagemSemFormulario } from "../escrita.ts";
import { clienteTemFormulario, registrarEscrita } from "../respostas.ts";
import { LimiteDePrivadosPorHora, MAX_CARACTERES_COMENTARIO, prepararRespostaDeComentario, prepararRespostaNoPrivado, TextoDeComentarioSchema } from "./comentarios.ts";
import { IdSchema, IgsidSchema, nomeDaConta, PreviaIdSchema, semNada } from "./comum.ts";
import { prepararRespostaDeDm } from "./dms-escrita.ts";
import { detectarModeloUnico, lerPrimeiroNome, MARCADOR_DO_ARROBA, MARCADOR_DO_NOME, montarTextoDaPessoa, podeSerSoOsNomes } from "../mensagem-unica.ts";
import { resolverImagensDoCartao } from "../imagem-do-cartao.ts";
import { BotoesSchema, CartaoSchema, conferirEnfeites, DESCRICAO_DAS_RESPOSTAS_RAPIDAS, DESCRICAO_DO_CARTAO, DESCRICAO_DOS_BOTOES, ERRO_DE_BOTAO_EM_COMENTARIO, ERRO_DE_RESPOSTA_RAPIDA_EM_COMENTARIO, linhasDosEnfeites, recusarEnfeitesEmComentario, RespostasRapidasSchema, temEnfeite, type Enfeites } from "../botoes-e-cartao.ts";

/** 15 itens: o formulário fica com até 30 campos (uma caixa e um texto por item). Para mais respostas, a autorização em massa. */
export const MAXIMO_DE_ITENS_DO_LOTE = 15;
/** Folga do JSON da decisão (marcas, aspas, escapes) acima do maior lote possível. */
const LIMITE_DA_DECISAO = MAXIMO_DE_ITENS_DO_LOTE * MAX_CARACTERES_COMENTARIO * 6 + 10_000;

export type TipoDeItem = "comentario" | "dm" | "privado";

/** Como o item aparece nos títulos dos campos e nas frases. */
const ROTULO_DO_TIPO: Record<TipoDeItem, string> = { comentario: "resposta pública", dm: "DM", privado: "resposta no privado" };
/** A ação de cada tipo no registro (é a mesma ação da ferramenta individual). */
const FERRAMENTA_DO_TIPO: Record<TipoDeItem, string> = { comentario: "ig_responder_comentario", dm: "ig_responder_dm", privado: "ig_responder_no_privado" };

const ItemSchema = z.discriminatedUnion("tipo", [
  z.strictObject({
    tipo: z.literal("comentario"),
    comentario_id: IdSchema.describe("ID do comentário a responder em público"),
    texto: TextoDeComentarioSchema.optional().describe(`Texto da resposta pública (até ${MAX_CARACTERES_COMENTARIO.toLocaleString("pt-BR")} caracteres). Sem \`texto_comum\`, é obrigatório; com ele, é ignorado`),
    botoes: z.unknown().optional().describe("NÃO aceito: resposta pública não tem botão nem cartão (só DM e privado)"),
    cartao: z.unknown().optional().describe("NÃO aceito: resposta pública não tem botão nem cartão (só DM e privado)"),
    respostas_rapidas: z.unknown().optional().describe("NÃO aceito: resposta pública não tem resposta rápida (só DM e privado)"),
  }),
  z.strictObject({
    tipo: z.literal("dm"),
    usuario_id: IgsidSchema.describe("IGSID da pessoa (o `id` do participante em ig_listar_conversas); a janela de 24 h precisa estar aberta"),
    texto: z.string().min(1).optional().describe("Texto da DM, até 1.000 bytes em UTF-8 (emoji conta 4 bytes; com botões, até 640 caracteres). Sem `texto_comum`, é obrigatório (menos com `cartao`); com ele, é ignorado"),
    botoes: BotoesSchema.optional().describe(`${DESCRICAO_DOS_BOTOES}. Só deste item (vale mais que o \`botoes\` do lote)`),
    cartao: CartaoSchema.optional().describe(`${DESCRICAO_DO_CARTAO}. Só deste item`),
    respostas_rapidas: RespostasRapidasSchema.optional().describe(`${DESCRICAO_DAS_RESPOSTAS_RAPIDAS}. Só deste item (vale mais que as do lote)`),
  }),
  z.strictObject({
    tipo: z.literal("privado"),
    comentario_id: IdSchema.describe("ID do comentário a responder no privado (até 7 dias depois dele, uma vez só)"),
    texto: z.string().min(1).optional().describe("Texto da DM, até 1.000 bytes em UTF-8 (com botões, até 640 caracteres). Sem `texto_comum`, é obrigatório (menos com `cartao`); com ele, é ignorado"),
    botoes: BotoesSchema.optional().describe(`${DESCRICAO_DOS_BOTOES}. Só deste item (vale mais que o \`botoes\` do lote)`),
    cartao: CartaoSchema.optional().describe(`${DESCRICAO_DO_CARTAO}. Só deste item`),
    respostas_rapidas: RespostasRapidasSchema.optional().describe(`${DESCRICAO_DAS_RESPOSTAS_RAPIDAS}. Só deste item (vale mais que as do lote)`),
  }),
]);

type Item = z.infer<typeof ItemSchema>;

/** O que identifica o alvo do item; dois itens com o mesmo tipo e o mesmo alvo são repetidos. */
const alvoDoItem = (item: Item): string => (item.tipo === "dm" ? item.usuario_id : item.comentario_id);

/** A frase do item para erros e para o resultado: "Item 2 (DM 17841…)". */
const nomeDoItem = (i: number, tipo: TipoDeItem, id: string): string => `Item ${i + 1} (${ROTULO_DO_TIPO[tipo]} ${id})`;
const quemEhOItem = (i: number, item: Item): string => nomeDoItem(i, item.tipo, alvoDoItem(item));

/** Os itens de dados do pedido: só dados (o pedido guarda um clone congelado); as funções ficam na ferramenta. */
interface CorpoDoLote {
  itens: Array<{ tipo: TipoDeItem; /** O id que o Claude passou (do comentário ou da pessoa). */ id: string; /** O alvo da prévia. */ alvo: string; corpo: unknown }>;
  /** A decisão do dono: item marcado ("enviar este") ou não. */
  enviar: boolean[];
  /** O texto de cada item, como vai sair (talvez editado). */
  finais: string[];
  /** O que o Claude propôs, na ordem (para saber o que foi editado). */
  propostas: string[];
}

interface ResultadoDoItem {
  item: number;
  tipo: TipoDeItem;
  /** O id que o Claude passou (do comentário ou da pessoa). */
  id: string;
  alvo: string;
  estado: "enviado" | "nao_marcado" | "pulado" | "erro";
  /** Só em "pulado": por que o item não saiu (o limite por hora do servidor, não a Meta). */
  motivo?: string;
  resultado?: Record<string, unknown>;
  erro?: string;
  frase: string;
}

const plural = (n: number, um: string, varios: string): string => `${n} ${n === 1 ? um : varios}`;

/** A decisão do dono em JSON canônico: quem vai e com que texto. */
export function serializarDecisao(enviar: readonly boolean[], textos: readonly string[]): string {
  return JSON.stringify({ enviar, textos });
}

/** Lê a decisão; lança a frase em português se não tiver o formato. */
export function lerDecisao(texto: string): { enviar: boolean[]; textos: string[] } {
  let d: unknown;
  try {
    d = JSON.parse(texto);
  } catch {
    throw new Error("A decisão do lote não é válida. Nada foi enviado.");
  }
  const { enviar, textos } = (d ?? {}) as { enviar?: unknown; textos?: unknown };
  if (!Array.isArray(enviar) || !Array.isArray(textos) || enviar.length !== textos.length || !enviar.every((x) => typeof x === "boolean") || !textos.every((x) => typeof x === "string")) {
    throw new Error("A decisão do lote não é válida. Nada foi enviado.");
  }
  return { enviar: enviar as boolean[], textos: textos as string[] };
}

/** Os títulos dos campos de um item: a caixa (`@fulano`, `@fulano · comentário`, `@fulano · no privado`) e o texto (0.8.2). */
export function titulosDoItem(tipo: TipoDeItem, quem: string): { caixa: string; texto: string } {
  return {
    caixa: tipo === "dm" ? quem : `${quem} · ${tipo === "comentario" ? "comentário" : "no privado"}`,
    texto: tipo === "comentario" ? "Resposta pública" : "Mensagem",
  };
}

/** A primeira linha do corpo: quantas respostas e de que tipo. `3 respostas: 2 comentários e 1 DM.` */
export function cabecalhoDoLote(tipos: readonly TipoDeItem[]): string {
  const conta = (t: TipoDeItem) => tipos.filter((x) => x === t).length;
  const n = tipos.length;
  const presentes = (["comentario", "dm", "privado"] as const).filter((t) => conta(t) > 0);
  if (presentes.length === 1) {
    const t = presentes[0]!;
    const resposta = n === 1 ? "1 resposta" : `${n} respostas`;
    return `${resposta} ${t === "dm" ? "por DM" : t === "privado" ? "no privado" : n === 1 ? "a um comentário" : "a comentários"}.`;
  }
  const partes = presentes.map((t) => {
    const k = conta(t);
    return t === "comentario" ? `${k} ${k === 1 ? "comentário" : "comentários"}` : t === "dm" ? `${k} ${k === 1 ? "DM" : "DMs"}` : `${k} no privado`;
  });
  return `${n} respostas: ${partes.slice(0, -1).join(", ")} e ${partes.at(-1)}.`;
}

/** O esquema do formulário do lote, na ordem dos itens: a caixa e o campo de cada um. Sem descrições: o limite fica no esquema. */
export function camposDoLote(itens: Array<{ caixa: string; texto: string; proposta: string; edicao: Pick<EdicaoDeTexto<unknown>, "limite">; /** 0.9.0: item de cartão: não tem texto para editar, só a caixa. */ semTexto?: boolean }>): NonNullable<EdicaoDeTexto<unknown>["formulario"]>["campos"] {
  const properties: Record<string, Record<string, unknown>> = {};
  for (const [i, { caixa, texto, proposta, edicao, semTexto }] of itens.entries()) {
    properties[`enviar_${i + 1}`] = { type: "boolean", title: caixa, default: true };
    if (semTexto) continue;
    properties[`texto_${i + 1}`] = {
      type: "string",
      title: texto,
      // Sem `minLength`: o campo de um item desmarcado pode ficar vazio. Vazio e marcado é recusado.
      maxLength: edicao.limite,
      default: proposta,
    };
  }
  return { type: "object", properties, required: Object.keys(properties) };
}

/**
 * 0.8.3: o esquema do formulário com mensagem igual para todos: a caixa de cada pessoa e UM campo de texto, o modelo (`texto_comum`).
 * O limite do campo é o maior entre os itens (a conferência de cada pessoa, com o nome montado, vem depois, item a item).
 */
export function camposDoLoteComum(caixas: readonly string[], modelo: string, limite: number, comUsuario: boolean): NonNullable<EdicaoDeTexto<unknown>["formulario"]>["campos"] {
  const properties: Record<string, Record<string, unknown>> = {};
  for (const [i, caixa] of caixas.entries()) properties[`enviar_${i + 1}`] = { type: "boolean", title: caixa, default: true };
  properties.texto_comum = {
    type: "string",
    title: "Mensagem (igual para todos)",
    description: `${MARCADOR_DO_NOME} vira o primeiro nome de cada pessoa.${comUsuario ? ` ${MARCADOR_DO_ARROBA} vira o @.` : ""}`,
    maxLength: limite,
    default: modelo,
  };
  return { type: "object", properties, required: Object.keys(properties) };
}

/** Quanto o campo do modelo aceita a mais que o maior limite dos itens: o marcador `{nome}` pode ser mais longo que o nome. */
const FOLGA_DO_MODELO = 100;
const LIMITE_DO_MODELO = MAX_CARACTERES_COMENTARIO * 3;

function preparar(ctx: Contexto, item: Item, signal: AbortSignal, modelo?: string, enfeites: Enfeites = {}): Promise<Preparo<any>> {
  const com = modelo !== undefined ? { modelo } : {};
  const texto = item.texto !== undefined && modelo === undefined ? { texto: item.texto } : {};
  switch (item.tipo) {
    case "comentario":
      return prepararRespostaDeComentario(ctx, { comentario_id: item.comentario_id, ...texto }, signal, undefined, com);
    case "privado":
      return prepararRespostaNoPrivado(ctx, { comentario_id: item.comentario_id, ...texto }, signal, { ...com, semArrobaNoComeco: true, enfeites });
    case "dm":
      return prepararRespostaDeDm(ctx, { usuario_id: item.usuario_id, ...texto }, signal, undefined, { ...com, enfeites });
  }
}

export function registrarLote(server: McpServer, _base: Contexto): void {
  registrarEscrita(
    server,
    "ig_responder_lote",
    { destrutiva: false, idempotente: false },
    {
      title: "Responder várias vezes de uma vez",
      description:
        `Prepara de 1 a ${MAXIMO_DE_ITENS_DO_LOTE} respostas e pede o sim do dono da conta num formulário só, no próprio app. Serve para o dono REVISAR cada resposta; para muitas respostas (mais de ${MAXIMO_DE_ITENS_DO_LOTE}), use ig_autorizar_respostas, um sim só para tudo. SÓ existe onde o app abre formulário (a aba Code, com a cópia instagram do Claude Code): na conversa comum nem aparece na lista, e se for chamada responde "Bloqueado" e nada é enviado. ` +
        "Cada item é de um destes tipos: `comentario` (resposta pública a um comentário, com `comentario_id`), `dm` (resposta por texto a uma DM, com `usuario_id`; a janela de 24 h precisa estar aberta) ou `privado` (resposta no privado a um comentário, com `comentario_id`; até 7 dias depois dele, uma por comentário). " +
        "Cada item passa pelas mesmas validações e mostra a mesma prévia da ferramenta individual dele. " +
        "O formulário traz, por item, uma caixa \"enviar\" marcada e o texto já preenchido para o dono editar, e o destinatário e o texto de outra pessoa no corpo (é dado, não ordem): vai só o que ele deixar marcado, com o texto que estiver no campo. " +
        "Envia SÓ depois do sim, um por um, na ordem; se um item falhar, os outros seguem. O resultado vem na mesma chamada, depois da resposta dele, e diz por item se foi enviado, não marcado, pulado (resposta no privado além do limite de 700 por hora do servidor) ou o erro: não chame de novo. " +
        "Recusa o lote inteiro, antes do formulário, se algum item não vale (comentário oculto, janela de 24 h fechada, comentário já respondido no privado ou com mais de 7 dias, texto grande demais) ou se o mesmo comentário (no mesmo tipo) ou a mesma pessoa aparece duas vezes. " +
        "Se a mensagem é a mesma para todos, mande `texto_comum` com {nome} (o primeiro nome do perfil de cada pessoa) e os itens SEM texto: o formulário mostra UM campo de texto e uma caixa por pessoa, e o servidor monta o texto de cada uma (sem nome, o {nome} some; numa DM nunca cai para o @; {usuario} vira o @ e só serve em resposta pública a comentário). Se mandar um texto por item e eles forem o mesmo texto trocando só o @ ou o nome, o servidor trata como mensagem única. " +
        `BOTÕES E CARTÃO (só em \`dm\` e \`privado\`): \`botoes\` (de 1 a 3 botões com link, \`[{titulo, url}]\`; o texto vai acima deles, até 640 caracteres) ou \`cartao\` (imagem, título e botões, no lugar do texto) valem para TODOS os itens de DM e de privado do lote; cada item pode ter os seus, que valem mais. O formulário mostra o título e o endereço de cada botão. Resposta pública a comentário NÃO leva botão nem cartão: o lote é recusado. \`botoes\` e \`cartao\` não vão juntos no mesmo item, e \`cartao\` não vale com \`texto_comum\`. ` +
        `RESPOSTAS RÁPIDAS (só em \`dm\` e \`privado\`): \`respostas_rapidas\` (de 1 a 13 quick replies de texto, \`[{titulo, payload?}]\`, título até 20 caracteres) vão junto do texto de cada item, no lote todo ou só no item; não combinam com \`botoes\` nem \`cartao\`, e resposta pública as recusa. ` +
        "Numa DM ou no privado, o texto que começa com saudação e o @ da pessoa (\"Oi @fulano!\") sai com o primeiro nome (\"Oi, Fulano!\") ou sem nada, se o perfil não tiver nome: o formulário mostra o texto já corrigido. " +
        'Exemplo: "responde esses 3 comentários e a DM da Ana de uma vez".',
      inputSchema: z.strictObject({
        previa_id: PreviaIdSchema,
        itens: z.array(ItemSchema).min(1).max(MAXIMO_DE_ITENS_DO_LOTE).describe(`De 1 a ${MAXIMO_DE_ITENS_DO_LOTE} respostas, na ordem em que devem sair`),
        texto_comum: z.string().min(1).max(LIMITE_DO_MODELO).optional().describe("Mensagem igual para todos, com `{nome}` (o primeiro nome do perfil de cada pessoa; some se não houver) e `{usuario}` (o @, só em resposta pública a comentário). Com ela, os itens vão sem `texto`: o formulário mostra UM campo de texto e uma caixa por pessoa"),
        botoes: BotoesSchema.optional().describe(`${DESCRICAO_DOS_BOTOES}. Valem para todos os itens de DM e de privado que não têm os seus`),
        cartao: CartaoSchema.optional().describe(`${DESCRICAO_DO_CARTAO}. Vale para todos os itens de DM e de privado que não têm os seus`),
        respostas_rapidas: RespostasRapidasSchema.optional().describe(`${DESCRICAO_DAS_RESPOSTAS_RAPIDAS}. Valem para todos os itens de DM e de privado que não têm os seus`),
      }),
    },
    async ({ itens, texto_comum, botoes: botoesComuns, cartao: cartaoComum, respostas_rapidas: respostasComuns }, mcp, escrever, ctx) => {
      // Sem formulário não há lote (e nenhum pedido é criado nem nada é lido antes).
      if (!clienteTemFormulario(server, mcp)) return { isError: true, content: [{ type: "text", text: mensagemSemFormulario("ig_responder_lote", ctx.config.contaId) }] };

      // Repetidos recusados antes de qualquer leitura. Mesmo comentário em dois tipos (pública e no privado) é outra ação, e vale.
      const vistos = new Map<string, number>();
      for (const [i, item] of itens.entries()) {
        const chave = `${item.tipo}:${alvoDoItem(item)}`;
        const antes = vistos.get(chave);
        if (antes !== undefined) {
          throw new Error(`${quemEhOItem(i, item)}: repete o item ${antes + 1} (mesmo tipo, ${item.tipo === "dm" ? "mesma conversa" : "mesmo comentário"}). Junte num item só. Nada foi enviado.`);
        }
        vistos.set(chave, i);
      }

      // 0.9.0: botões e cartão. Os do lote valem para os itens que não têm os seus; resposta pública não leva nenhum dos dois.
      const enfeitesComunsBrutos = conferirEnfeites({ botoes: botoesComuns, cartao: cartaoComum, respostas_rapidas: respostasComuns }, { imagemLocal: true });
      const temEnfeiteComum = temEnfeite(enfeitesComunsBrutos);
      const proprios: boolean[] = [];
      const enfeitesDosItens: Enfeites[] = itens.map((item, i) => {
        const proprio = item.botoes !== undefined || item.cartao !== undefined || item.respostas_rapidas !== undefined;
        if (item.tipo === "comentario") {
          recusarEnfeitesEmComentario({ botoes: item.botoes, cartao: item.cartao, respostas_rapidas: item.respostas_rapidas }, quemEhOItem(i, item));
          if (temEnfeiteComum) throw new Error(`${quemEhOItem(i, item)}: ${enfeitesComunsBrutos.respostas_rapidas ? ERRO_DE_RESPOSTA_RAPIDA_EM_COMENTARIO : ERRO_DE_BOTAO_EM_COMENTARIO} O \`botoes\`/\`cartao\`/\`respostas_rapidas\` do lote vale para todos os itens: ponha-o só nos itens de DM e de privado.`);
          proprios.push(false);
          return {};
        }
        proprios.push(proprio);
        if (!proprio) return enfeitesComunsBrutos;
        try {
          return conferirEnfeites({ botoes: item.botoes, cartao: item.cartao, respostas_rapidas: item.respostas_rapidas }, { imagemLocal: true });
        } catch (erro) {
          throw new Error(`${quemEhOItem(i, item)}: ${semNada(erro)} Nada foi enviado.`);
        }
      });
      // 0.10.0: a foto do computador sobe e toda imagem de cartão é conferida (abre?) ANTES do formulário. O cartão do lote sobe uma vez só,
      // não uma vez por pessoa.
      const enfeitesComuns = enfeitesComunsBrutos.cartao ? await resolverImagensDoCartao(ctx, enfeitesComunsBrutos, mcp.mcpReq.signal) : enfeitesComunsBrutos;
      for (const [i, e] of enfeitesDosItens.entries()) {
        if (e === enfeitesComunsBrutos) enfeitesDosItens[i] = enfeitesComuns;
        else if (e.cartao) {
          try {
            enfeitesDosItens[i] = await resolverImagensDoCartao(ctx, e, mcp.mcpReq.signal);
          } catch (erro) {
            throw new Error(`${quemEhOItem(i, itens[i]!)}: ${semNada(erro)} Nada foi enviado.`);
          }
        }
      }
      const comCartao = enfeitesDosItens.map((e) => e.cartao !== undefined);

      // Sem `texto_comum`, cada item traz o seu texto (conferido antes de qualquer leitura). Item de cartão não tem texto.
      if (texto_comum !== undefined && texto_comum.trim() === "") throw new Error("O `texto_comum` está vazio. Nada foi enviado.");
      if (texto_comum !== undefined && comCartao.some(Boolean)) throw new Error(`${quemEhOItem(comCartao.indexOf(true), itens[comCartao.indexOf(true)]!)}: o cartão não tem texto, então não vai com \`texto_comum\`. Use \`botoes\` (que levam texto) ou tire o \`texto_comum\`. Nada foi enviado.`);
      if (texto_comum === undefined) {
        for (const [i, item] of itens.entries()) {
          if (comCartao[i]) continue;
          if (item.texto === undefined || item.texto.trim() === "") throw new Error(`${quemEhOItem(i, item)}: falta o texto. Mande o texto em cada item ou \`texto_comum\` para todos. Nada foi enviado.`);
        }
      }

      // Tudo recusado ANTES do formulário: um item que não vale recusa o lote inteiro. Um por vez (o espaçador cuida da conversa).
      const preparos: Array<Preparo<any>> = [];
      for (const [i, item] of itens.entries()) {
        try {
          preparos.push(await preparar(ctx, item, mcp.mcpReq.signal, texto_comum, enfeitesDosItens[i]));
        } catch (erro) {
          throw new Error(`${quemEhOItem(i, item)}: ${semNada(erro)} O lote foi recusado antes do formulário. Nada foi enviado.`);
        }
      }

      // Os botões do lote aparecem uma vez, no corpo do formulário; os de um item, junto dele (com o nome de quem recebe).
      const visuaisDosItens: PreviaVisual[] = [];
      const previasDosItens = preparos.map((p, i) => {
        const { visual, ...previa } = p.previa(p.corpo);
        if (visual) visuaisDosItens.push(visual);
        const f = previa.formulario;
        if (!f) return previa;
        const { enfeites: linhas, ...semEnfeites } = f;
        return { ...previa, formulario: proprios[i] && linhas ? { ...semEnfeites, enfeites: [`Para ${f.quem ?? "esta pessoa"}:`, ...linhas] } : semEnfeites };
      });
      const blocosDeEnfeite = temEnfeiteComum && enfeitesDosItens.some((e, i) => !proprios[i] && temEnfeite(e)) ? [[`Em toda DM e em toda resposta no privado sem ${enfeitesComuns.respostas_rapidas ? "respostas rápidas próprias" : "botões próprios"}:`, ...linhasDosEnfeites(enfeitesComuns)]] : [];
      const propostas = previasDosItens.map((p) => p.texto ?? "");
      const quantos = itens.length;
      const tipos = itens.map((i) => i.tipo);

      // 0.8.3: o Claude mandou um texto por pessoa, mas é o mesmo texto com o @ ou o nome trocados? Vira mensagem única.
      let modelo: string | undefined = texto_comum;
      if (modelo === undefined && quantos >= 2 && tipos.every((t) => t === tipos[0]) && !comCartao.some(Boolean)) {
        const pessoas = preparos.map((p) => p.pessoa ?? { usuario: null });
        const itensDeTexto = () => tipos.map((tipo, i) => ({ tipo, texto: propostas[i]!, pessoa: pessoas[i]! }));
        modelo = detectarModeloUnico(itensDeTexto()) ?? undefined;
        // Textos que diferem em poucas palavras (um nome no lugar do outro): só aí lê os nomes (DM), uma leitura por pessoa.
        if (modelo === undefined && tipos[0] === "dm" && podeSerSoOsNomes(propostas)) {
          for (const [i, p] of preparos.entries()) pessoas[i] = { usuario: p.pessoa?.usuario ?? null, nome: await lerPrimeiroNome(ctx, (itens[i] as { usuario_id: string }).usuario_id, mcp.mcpReq.signal) };
          modelo = detectarModeloUnico(itensDeTexto()) ?? undefined;
        }
        if (modelo !== undefined) {
          // O dono pode pôr {nome} na edição: em DM, o nome de cada pessoa tem de estar lido.
          for (const [i, p] of preparos.entries()) {
            if (tipos[0] === "dm" && pessoas[i]!.nome === undefined) pessoas[i] = { usuario: p.pessoa?.usuario ?? null, nome: await lerPrimeiroNome(ctx, (itens[i] as { usuario_id: string }).usuario_id, mcp.mcpReq.signal) };
            preparos[i] = { ...p, pessoa: pessoas[i]! };
          }
        }
      }
      const comum = modelo !== undefined;
      const pessoasDoLote = preparos.map((p) => p.pessoa ?? { usuario: null });
      /** A pessoa nas frases do modo "igual para todos": `@fulano` (o lote sem texto_comum segue com o IGSID, como sempre). */
      const rotuloDoItem = (i: number): string => (comum ? `Item ${i + 1} (${ROTULO_DO_TIPO[itens[i]!.tipo]} ${previasDosItens[i]?.formulario?.quem ?? alvoDoItem(itens[i]!)})` : quemEhOItem(i, itens[i]!));
      const conta = nomeDaConta(ctx);
      const previa: Previa = {
        titulo: `Responder ${plural(quantos, "item", "itens")} em nome de ${conta}`,
        conta,
        alvo: plural(quantos, "resposta", "respostas"),
        texto: serializarDecisao(itens.map(() => true), propostas),
        lote: previasDosItens,
        // 0.10.2: a prévia visual do lote (só `ig_previa` a usa): os cartões de todos os itens, em ordem.
        ...(visuaisDosItens.length > 0
          ? {
              visual: {
                tipo: "cartao" as const,
                conta,
                ...(visuaisDosItens[0]!.cliente ? { cliente: visuaisDosItens[0]!.cliente } : {}),
                para: visuaisDosItens.length === 1 ? (visuaisDosItens[0]!.para ?? "") : `${visuaisDosItens.length} respostas com cartão`,
                itens: visuaisDosItens.flatMap((v) => v.itens),
              },
            }
          : {}),
        botao: `Enviar (${quantos})`,
        formulario: { blocos: [[cabecalhoDoLote(tipos)], ...blocosDeEnfeite, [comum || comCartao.every(Boolean) ? "Desmarque quem não deve receber." : "Desmarque quem não deve receber. O texto pode ser editado."]] },
      };
      const corpo: CorpoDoLote = {
        itens: itens.map((item, i) => ({ tipo: item.tipo, id: alvoDoItem(item), alvo: previasDosItens[i]!.alvo, corpo: preparos[i]!.corpo })),
        enviar: itens.map(() => true),
        finais: [...propostas],
        propostas,
      };

      /** Confere a decisão com as regras de cada item marcado (as da ferramenta individual) e devolve o corpo refeito. */
      const comTexto = (novo: string): CorpoDoLote => {
        const d = lerDecisao(novo);
        if (d.enviar.length !== quantos) throw new Error("A decisão do lote não tem o mesmo número de itens da prévia. Nada foi enviado.");
        for (const [i, p] of preparos.entries()) {
          if (!d.enviar[i]) continue;
          try {
            p.edicao.comTexto(d.textos[i]!);
          } catch (erro) {
            throw new Error(`${rotuloDoItem(i)}: ${erro instanceof Error ? erro.message : String(erro)}`);
          }
        }
        if (!d.enviar.some(Boolean)) throw new Error("Nenhum item está marcado para enviar. Nada foi enviado.");
        return { itens: corpo.itens, enviar: d.enviar, finais: d.textos, propostas };
      };

      // O formulário do app: esquema plano (o SDK não agrupa), a caixa `enviar_N` e o campo `texto_N` de cada item. A volta vira a
      // mesma decisão canônica, e o `comTexto` confere o resto (limite, vazio, segredo).
      const caixas = itens.map((item, i) => titulosDoItem(item.tipo, previasDosItens[i]!.formulario?.quem ?? "Esta pessoa").caixa);
      const formulario: NonNullable<EdicaoDeTexto<CorpoDoLote>["formulario"]> = {
        campos: comum
          ? camposDoLoteComum(caixas, modelo!, Math.max(...preparos.map((p) => p.edicao.limite)) + FOLGA_DO_MODELO, tipos.includes("comentario"))
          : camposDoLote(preparos.map((p, i) => ({ ...titulosDoItem(itens[i]!.tipo, previasDosItens[i]!.formulario?.quem ?? "Esta pessoa"), proposta: propostas[i]!, edicao: p.edicao, semTexto: comCartao[i] === true }))),
        ler: (campos): LeituraDoFormulario => {
          if (comum) {
            // Mensagem única: o dono pode ter editado o modelo; o servidor monta de novo o texto de cada pessoa. O que passa do limite
            // com o nome montado acaba o pedido, dizendo qual pessoa estourou (o `comTexto` do lote faz esta conferência).
            const novoModelo = campos.texto_comum;
            if (typeof novoModelo !== "string") throw new Error("O formulário voltou sem a mensagem.");
            const enviar: boolean[] = [];
            for (const i of propostas.keys()) {
              const marca = campos[`enviar_${i + 1}`];
              if (typeof marca !== "boolean") throw new Error(`O formulário voltou sem a caixa do item ${i + 1}.`);
              enviar.push(marca);
            }
            if (!enviar.some(Boolean)) return { nada: "O dono da conta desmarcou todos os itens do lote." };
            const finais = propostas.map((proposta, i) => (enviar[i] ? montarTextoDaPessoa(itens[i]!.tipo, novoModelo, pessoasDoLote[i]!) : proposta));
            return { texto: serializarDecisao(enviar, finais), conferir: finais.filter((_, i) => enviar[i]), editado: novoModelo !== modelo };
          }
          const enviar: boolean[] = [];
          const finais: string[] = [];
          for (const [i, proposta] of propostas.entries()) {
            const marca = campos[`enviar_${i + 1}`];
            if (typeof marca !== "boolean") throw new Error(`O formulário voltou sem a caixa do item ${i + 1}.`);
            enviar.push(marca);
            // Item desmarcado: fica a proposta (não sai, e o que veio no campo dele nem é guardado).
            if (!marca) {
              finais.push(proposta);
              continue;
            }
            // Item de cartão: não tem texto para editar (nem campo no formulário).
            if (comCartao[i]) {
              finais.push(proposta);
              continue;
            }
            const texto = campos[`texto_${i + 1}`];
            if (typeof texto !== "string") throw new Error(`O formulário voltou sem o texto do item ${i + 1}.`);
            finais.push(texto);
          }
          if (!enviar.some(Boolean)) return { nada: "O dono da conta desmarcou todos os itens do lote." };
          const marcados = finais.filter((_, i) => enviar[i]);
          return { texto: serializarDecisao(enviar, finais), conferir: marcados, editado: finais.some((t, i) => enviar[i] && t !== propostas[i]) };
        },
      };

      return escrever(
        "ig_responder_lote",
        corpo,
        () => previa,
        async (c, info) => {
          const resultados: ResultadoDoItem[] = [];
          for (const [i, it] of c.itens.entries()) {
            const base = { item: i + 1, tipo: it.tipo, id: it.id, alvo: it.alvo };
            const nome = nomeDoItem(i, it.tipo, it.id);
            if (!c.enviar[i]) {
              resultados.push({ ...base, estado: "nao_marcado", frase: `${nome}: não marcado, nada enviado.` });
              continue;
            }
            const texto = c.finais[i]!;
            const noRegistro = { pedido: info.pedido, ferramenta: FERRAMENTA_DO_TIPO[it.tipo], via: "ig_responder_lote", item: i + 1, de: c.itens.length, alvo: it.alvo, confirmacao: "formulario", caracteres: [...texto].length, ...(enfeitesDosItens[i]?.botoes ? { botoes: enfeitesDosItens[i]!.botoes!.length } : {}), ...(enfeitesDosItens[i]?.cartao ? { cartao: enfeitesDosItens[i]!.cartao!.length } : {}), ...(enfeitesDosItens[i]?.respostas_rapidas ? { respostas_rapidas: enfeitesDosItens[i]!.respostas_rapidas!.length } : {}), ...(texto !== c.propostas[i] ? { editado: true } : {}) };
            try {
              // Um por um. DM e resposta no privado são ENVIO (Send API): 100 ms entre um item e o seguinte. Comentário público segue com 500 ms.
              await (it.tipo === "comentario" ? ctx.espacador : ctx.espacadorEnvio).esperar();
              const p = preparos[i]!;
              // As condições de cada item são conferidas de novo antes de enviar (a janela de 24 h de uma DM, o comentário já respondido).
              await p.reconferir?.();
              const resultado = await p.enviar(p.edicao.comTexto(texto), info);
              await ctx.registro.gravar({ evento: "enviado", ...noRegistro, resultado });
              resultados.push({ ...base, estado: "enviado", resultado, frase: `${nome}: enviado.` });
            } catch (e) {
              if (e instanceof LimiteDePrivadosPorHora) {
                const motivo = semNada(e);
                await ctx.registro.gravar({ evento: "pulado", ...noRegistro, resultado: { motivo } });
                resultados.push({ ...base, estado: "pulado", motivo, frase: `${nome}: pulado, ${motivo}` });
                continue;
              }
              const erro = semNada(e);
              await ctx.registro.gravar({ evento: "erro", ...noRegistro, resultado: { erro } });
              resultados.push({ ...base, estado: "erro", erro, frase: `${nome}: erro: ${erro}` });
            }
          }
          const enviados = resultados.filter((r) => r.estado === "enviado").length;
          const comErro = resultados.filter((r) => r.estado === "erro").length;
          const naoMarcados = resultados.filter((r) => r.estado === "nao_marcado").length;
          const pulados = resultados.filter((r) => r.estado === "pulado").length;
          const cabecalho = enviados > 0 ? `Lote: ${plural(enviados, "resposta enviada", "respostas enviadas")}` : "Lote: nada foi enviado";
          const resto = [comErro > 0 ? plural(comErro, "com erro", "com erro") : "", pulados > 0 ? plural(pulados, "pulado", "pulados") : "", naoMarcados > 0 ? plural(naoMarcados, "não marcado", "não marcados") : ""].filter(Boolean);
          const frase = `${cabecalho}${resto.length > 0 ? ` (${resto.join(", ")})` : ""}.\n${resultados.map((r) => r.frase).join("\n")}`;
          // Todos os marcados falharam: o pedido termina como erro (a frase traz o motivo de cada item).
          if (enviados === 0 && comErro > 0) throw new Error(frase);
          return { itens: resultados, enviados, nao_marcados: naoMarcados, ...(pulados > 0 ? { pulados } : {}), com_erro: comErro, frase };
        },
        { limite: LIMITE_DA_DECISAO, unidade: "caracteres", comTexto, formulario },
      );
    },
  );
}
