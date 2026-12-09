// Ajudantes comuns a todas as ferramentas:
// - registrarLeitura / registrarEscrita, que já põem as anotações;
// - respostaJson: structuredContent + o mesmo JSON em texto;
// - paginaNoTeto: teto de 25.000 caracteres, devolvendo menos itens e o cursor do próximo;
// - todo erro vira resultado `isError` com texto limpo de segredos.

import { CLIENT_CAPABILITIES_META_KEY, type CallToolResult, type ClientCapabilities, type McpServer, type RegisteredTool, type ServerContext, type StandardSchemaWithJSON, type ToolAnnotations, type ToolCallback } from "@modelcontextprotocol/server";
import { getUiCapability } from "@modelcontextprotocol/ext-apps/server";
import { createHash } from "node:crypto";
import { inputRequired, inputResponse } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { CAMPOS_DE_HORA, comHorasLocais, fusoDaMaquina } from "./fuso.ts";
import { acharPrevia, daChamada } from "./previa-da-chamada.ts";
import { fecharPreviaDoPedido } from "./previa-visual.ts";
import { arrobaOuId, derivarContexto, escolherConta, rotuloDaConta, type ContaDoRegistro, type RegistroDeContas } from "./contas.ts";
import { idDoEstadoDoFormulario, type RetornoDoFormulario } from "./confirmacao.ts";
import { conferirDonoDoObjeto } from "./dono.ts";
import type { Contexto } from "./contexto.ts";
import { escondidaSemFormulario, executarEscrita, soComFormulario, ferramentaTemFormulario, mensagemSemFormulario, responderFormulario, URI_TELA, type Escrever, type EscreverBase } from "./escrita.ts";
import { limpar } from "./segredos.ts";
import type { Pagina } from "./graph.ts";

/** Teto de caracteres do texto de cada resposta. */
export const LIMITE_CARACTERES = 25_000;

export const ANOTACOES_LEITURA: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export interface TipoEscrita {
  /** Apaga ou sobrescreve algo (ex.: apagar comentário). */
  destrutiva: boolean;
  /** Repetir com os mesmos argumentos não tem efeito extra (ex.: esconder comentário). */
  idempotente: boolean;
}

export function anotacoesEscrita(tipo: TipoEscrita): ToolAnnotations {
  return { readOnlyHint: false, destructiveHint: tipo.destrutiva, idempotentHint: tipo.idempotente, openWorldHint: true };
}

export interface DefinicaoFerramenta<Entrada extends StandardSchemaWithJSON, Saida extends StandardSchemaWithJSON> {
  title: string;
  description: string;
  inputSchema: Entrada;
  /** Só nas ferramentas que sempre devolvem JSON. */
  outputSchema?: Saida;
}

/** `mcp` é o contexto da chamada do SDK; `ctx` é o Contexto da CONTA escolhida em `conta` (0.10.0): o cliente, o ID, o @ e as pastas dela. */
type Manipulador<Entrada extends StandardSchemaWithJSON> = (
  args: StandardSchemaWithJSON.InferOutput<Entrada>,
  mcp: ServerContext,
  ctx: Contexto,
) => Promise<CallToolResult>;

/**
 * 0.10.0: as ferramentas que NÃO levam o parâmetro `conta` do wrapper: a que lista as contas, o estado dos tokens, o caminho de reserva do
 * cartão (o pedido já sabe de qual conta é), a autorização em massa, que é uma só para todas as contas (ig_autorizar_respostas tem `contas`;
 * ig_estado_da_autorizacao mostra a contagem de cada conta; ig_parar_autorizacao para tudo) e as do Worker (um só para todas as contas).
 */
export const FERRAMENTAS_SEM_PARAMETRO_CONTA: ReadonlySet<string> = new Set([
  "ig_contas",
  "ig_painel",
  "ig_gerenciar_contas",
  "ig_estado_do_token",
  "ig_confirmar",
  "ig_confirmar_tela",
  "ig_cancelar_pedido",
  "ig_estado_pedido_tela",
  "ig_cancelar",
  "ig_autorizar_respostas",
  "ig_estado_da_autorizacao",
  "ig_parar_autorizacao",
  // Respostas automáticas, eventos e o token do webhook falam com o Worker, que serve todas as contas: cada ferramenta resolve a(s) conta(s)
  // sozinha (`conta` opcional: sem ela, todas; `contas` ao criar e mudar regra) e o formulário nomeia as contas de que se trata.
  "ig_listar_regras",
  "ig_criar_regra",
  "ig_editar_regra",
  "ig_apagar_regra",
  "ig_pausar_regras",
  "ig_disparos_das_regras",
  "ig_enviar_token_ao_webhook",
  "ig_eventos_recebidos",
  // 0.10.0, agendamento: o Worker guarda os agendados de todas as contas. Listar aceita `conta` opcional (sem ela, todas); mudar e cancelar
  // agem sobre um id, e a conta é a dele. Só `ig_agendar` pede `conta` (o wrapper), como `ig_publicar_*`.
  "ig_listar_agendados",
  "ig_reagendar",
  "ig_cancelar_agendado",
]);

const DESCRICAO_DO_PARAMETRO_CONTA = "@ ou ID da conta, ou o nome do cliente; obrigatório quando há mais de uma";

/** O esquema da ferramenta com o parâmetro opcional `conta` a mais (o que sobra nos argumentos nunca chega a ser usado pelo manipulador). */
function comParametroConta<Entrada extends StandardSchemaWithJSON>(schema: Entrada, nome: string): Entrada {
  if (!(schema instanceof z.ZodObject)) return schema;
  return schema.safeExtend({ conta: z.string().max(100).optional().describe(DESCRICAO_DO_PARAMETRO_CONTA) }) as unknown as Entrada;
}

/** O esquema de saída com `conta` e `cliente` (opcionais) a mais: com várias contas, cada resultado diz de qual conta é. */
function comIdentificacaoNaSaida<Saida extends StandardSchemaWithJSON>(schema: Saida | undefined): Saida | undefined {
  if (!schema || !(schema instanceof z.ZodObject)) return schema;
  const campos = (schema as z.ZodObject).shape;
  const extra: Record<string, z.ZodType> = {};
  if (!("conta" in campos)) extra.conta = z.string().optional().describe("Só com várias contas: de qual conta é este resultado (@ ou ID)");
  if (!("cliente" in campos)) extra.cliente = z.string().optional().describe("Só com várias contas e quando a conta tem nome de cliente");
  return Object.keys(extra).length > 0 ? ((schema as z.ZodObject).safeExtend(extra) as unknown as Saida) : schema;
}

/**
 * Com mais de uma conta, o resultado de uma ferramenta que agiu numa conta ganha `conta` (e `cliente`, se houver nome) no topo do
 * structuredContent e do JSON em texto. Erros, formulários pendentes e resultados que já trazem `conta` ficam como estão.
 */
function comIdentificacaoDaConta(r: CallToolResult, base: Contexto, c: ContaDoRegistro | undefined): CallToolResult {
  const registro = base.contas;
  if (!c || registro.contas.length <= 1 || r.isError || !Array.isArray(r.content)) return r;
  const cliente = registro.clienteDaConta(c);
  const ident: Record<string, unknown> = { conta: arrobaOuId(c), ...(cliente ? { cliente } : {}) };
  const sc = r.structuredContent as Record<string, unknown> | undefined;
  const saida: CallToolResult = { ...r };
  if (sc && typeof sc === "object" && !("conta" in sc)) saida.structuredContent = { ...ident, ...sc };
  const primeiro = r.content[0];
  if (primeiro && primeiro.type === "text") {
    try {
      const dados: unknown = JSON.parse(primeiro.text);
      if (typeof dados === "object" && dados !== null && !Array.isArray(dados) && !("conta" in dados)) {
        saida.content = [{ ...primeiro, text: JSON.stringify({ ...ident, ...(dados as Record<string, unknown>) }, null, 2) }, ...r.content.slice(1)];
      }
    } catch {
      // texto que não é JSON: o structuredContent já diz a conta
    }
  }
  return saida;
}

// ---- 0.10.0: a hora local ao lado de toda hora ISO dos resultados ----

/**
 * O esquema de saída com `<campo>_local` (e `fuso` no topo) a mais: como `conta` e `cliente`, o cliente MCP confere o resultado contra o
 * esquema, e o esquema gerado do Zod não aceita campo a mais. Desce por objetos, listas, opcionais e nulos.
 */
function comHorasNoEsquema(schema: z.ZodType, topo: boolean): z.ZodType {
  if (schema instanceof z.ZodObject) {
    const campos = schema.shape as Record<string, z.ZodType>;
    const trocados: Record<string, z.ZodType> = {};
    for (const [nome, campo] of Object.entries(campos)) {
      const novo = comHorasNoEsquema(campo, false);
      if (novo !== campo) trocados[nome] = novo;
      if (CAMPOS_DE_HORA.has(nome) && !(`${nome}_local` in campos)) trocados[`${nome}_local`] = z.string().optional().describe("A mesma hora, no relógio do dono (fuso do computador)");
    }
    if (topo && !("fuso" in campos)) trocados.fuso = z.string().optional().describe("O fuso do computador do dono; as horas `_local` valem nele");
    return Object.keys(trocados).length > 0 ? schema.safeExtend(trocados) : schema;
  }
  if (schema instanceof z.ZodArray) {
    const novo = comHorasNoEsquema(schema.element as z.ZodType, false);
    return novo === schema.element ? schema : z.array(novo);
  }
  if (schema instanceof z.ZodOptional) {
    const novo = comHorasNoEsquema(schema.unwrap() as z.ZodType, false);
    return novo === schema.unwrap() ? schema : novo.optional();
  }
  if (schema instanceof z.ZodNullable) {
    const novo = comHorasNoEsquema(schema.unwrap() as z.ZodType, false);
    return novo === schema.unwrap() ? schema : novo.nullable();
  }
  return schema;
}

/** Põe `<campo>_local` ao lado de cada hora ISO do resultado (no JSON estruturado e no texto) e o `fuso` uma vez. Erros e formulários ficam como estão. */
export function comHoraLocal(r: CallToolResult): CallToolResult {
  if (r.isError || !Array.isArray(r.content)) return r;
  const fuso = fusoDaMaquina();
  let saida: CallToolResult = r;
  const sc = r.structuredContent;
  if (sc && typeof sc === "object") {
    const { dados, achou } = comHorasLocais(sc);
    if (achou) saida = { ...saida, structuredContent: { ...(dados as Record<string, unknown>), fuso } };
  }
  const primeiro = r.content[0];
  if (primeiro && primeiro.type === "text") {
    try {
      const dados: unknown = JSON.parse(primeiro.text);
      if (typeof dados === "object" && dados !== null && !Array.isArray(dados)) {
        const { dados: novo, achou } = comHorasLocais(dados);
        if (achou) saida = { ...saida, content: [{ ...primeiro, text: JSON.stringify({ ...(novo as Record<string, unknown>), fuso }, null, 2) }, ...r.content.slice(1)] };
      }
    } catch {
      // texto que não é JSON: nada a acrescentar
    }
  }
  return saida;
}

// ---- 0.10.0: escrita sem `conta`: o formulário "Em qual conta?" ----

/** O `requestState` da pergunta de conta (o do formulário principal começa com `ig1.`). Leva o hash da chamada: só vale para ela. */
const PREFIXO_DA_ESCOLHA = "ig2.conta.";
export const ehEstadoDaEscolha = (estado: unknown): boolean => typeof estado === "string" && estado.startsWith(PREFIXO_DA_ESCOLHA);
const CHAVE_DA_ESCOLHA = "conta";

/** Qual conta cada pedido de formulário aberto escolheu (para o resultado dizer a conta quando a volta chega sem `conta`). */
const contasDosPedidos = new WeakMap<Contexto, Map<string, string>>();
function lembrarConta(base: Contexto, resultado: unknown, c: ContaDoRegistro): void {
  const id = idDoEstadoDoFormulario((resultado as { requestState?: unknown } | null | undefined)?.requestState);
  if (!id) return;
  let mapa = contasDosPedidos.get(base);
  if (!mapa) contasDosPedidos.set(base, (mapa = new Map()));
  mapa.set(id, c.id);
  if (mapa.size > 200) mapa.delete(mapa.keys().next().value as string);
}

function formularioDeConta(candidatas: readonly ContaDoRegistro[], estado: string, registro: RegistroDeContas): CallToolResult {
  const opcoes = candidatas.map((c) => rotuloDaConta(registro, c));
  const r = inputRequired({
    inputRequests: {
      [CHAVE_DA_ESCOLHA]: inputRequired.elicit({
        message: "Em qual conta?",
        requestedSchema: { type: "object", properties: { conta: { type: "string", title: "Conta", enum: opcoes } }, required: ["conta"] },
      }),
    },
    requestState: estado,
  });
  return r as unknown as CallToolResult;
}

export function textoDoErro(erro: unknown): string {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  return limpar(mensagem);
}

export function respostaErro(erro: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: textoDoErro(erro) }] };
}

/** structuredContent + o mesmo JSON em texto (a spec do MCP pede os dois). */
export function respostaJson(dados: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(dados, null, 2) }], structuredContent: dados };
}

/**
 * Avisa o progresso de uma chamada longa (`notifications/progress`), só se o cliente mandou `_meta.progressToken` no pedido.
 * É um aviso à parte: falhar em avisar nunca atrapalha o trabalho (erro engolido).
 */
export async function avisarProgresso(mcp: ServerContext, progresso: number, total: number, mensagem: string): Promise<void> {
  const token = mcp.mcpReq._meta?.progressToken;
  if (token === undefined) return;
  try {
    await mcp.mcpReq.notify({ method: "notifications/progress", params: { progressToken: token, progress: progresso, total, message: mensagem } });
  } catch {
    // sem canal para avisar: segue
  }
}

/** Visibilidade de uma ferramenta para o app do Claude (MCP Apps). */
export interface MetaDeTela {
  /** `["app"]` esconde a ferramenta do modelo; o padrão da spec é modelo e app. */
  visibility?: Array<"model" | "app">;
}

function metaDaTela(visibilidade?: MetaDeTela["visibility"]): Record<string, unknown> {
  // A chave plana `ui/resourceUri` é a forma antiga, para clientes mais velhos.
  return { ui: { resourceUri: URI_TELA, ...(visibilidade ? { visibility: visibilidade } : {}) }, "ui/resourceUri": URI_TELA };
}

// O servidor é criado de novo a cada chamada, mas o Contexto é um só: fabricaDeServidor liga um ao outro
// aqui, para registrarEscrita achar os pedidos pendentes sem mudar a assinatura que as outras fichas usam.
const contextos = new WeakMap<McpServer, Contexto>();

export function vincularContexto(server: McpServer, ctx: Contexto): void {
  contextos.set(server, ctx);
}

// 0.5.0: servidores em que as onze ações aparecem e rodam mesmo sem formulário (o cartão e a janela do Mac). Só os testes ligam
// (OpcoesServidor.cartaoSemFormulario); `stdio.ts` nunca liga, então o servidor de verdade nunca chega ao cartão por padrão.
const comCartaoSemFormulario = new WeakSet<McpServer>();

export function liberarCartaoSemFormulario(server: McpServer): void {
  comCartaoSemFormulario.add(server);
}

function contextoDe(server: McpServer): Contexto {
  const ctx = contextos.get(server);
  if (!ctx) throw new Error("Servidor sem Contexto: chame vincularContexto(server, ctx) em fabricaDeServidor.");
  return ctx;
}

/** O app do Claude declarou MCP Apps? (clientes de 2025: capacidades da conexão; de 2026-07-28: no pedido.) */
export function clienteTemTela(server: McpServer, mcp: ServerContext): boolean {
  const doPedido = (mcp.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
  const capacidades = (doPedido as ClientCapabilities | undefined) ?? server.server.getClientCapabilities();
  const ui = getUiCapability(capacidades);
  return ui !== undefined && (ui.mimeTypes === undefined || ui.mimeTypes.includes("text/html;profile=mcp-app"));
}

/**
 * 0.5.0: o app do Claude declarou formulário (elicitation, modo form)? Mesmas fontes do `clienteTemTela`. Um
 * `elicitation: {}` sem modos vale como formulário (a regra de antes dos modos, a mesma do SDK).
 */
export function clienteTemFormulario(server: McpServer, mcp: ServerContext): boolean {
  try {
    const doPedido = (mcp.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
    const capacidades = (doPedido as ClientCapabilities | undefined) ?? server.server.getClientCapabilities();
    const el = capacidades?.elicitation as { form?: unknown; url?: unknown } | undefined;
    return el !== undefined && el !== null && (el.form !== undefined || el.url === undefined);
  } catch {
    return false;
  }
}

/** O handler de `tools/list` que o McpServer do SDK guardou (o método é protegido no SDK 2.4.0; ver `esconderSemFormulario`). */
type HandlerDaLista = (pedido: unknown, mcp: ServerContext) => Promise<{ tools: Array<{ name: string }> } & Record<string, unknown>>;

/**
 * 0.5.0 (porte da 0.28.1 do WhatsApp): num app que não oferece formulário, as onze ações de FERRAMENTAS_ESCONDIDAS_SEM_FORMULARIO
 * (as dez de confirmação e o lote) não aparecem em `tools/list`. Assim, na aba Code, que enxerga a cópia aberta pelo Claude
 * Desktop (sem formulário) e a aberta pelo Claude Code (com formulário), o Claude só vê as ações na cópia que consegue
 * confirmar. Leitura, as ações diretas, `ig_estado_do_token`, `ig_status_publicacao` e o resto aparecem sempre, e o caminho
 * do cartão (`ig_confirmar`, `ig_cancelar`, as ferramentas só da tela, `ui://`) continua listado. Chamar uma ação escondida
 * responde "Bloqueado" (ver `registrarEscrita`).
 *
 * Onde filtra: no handler de `tools/list`, por pedido, com a mesma leitura de capacidades do `clienteTemFormulario` (era de
 * 2025: as do `initialize` da conexão; era de 2026: as que vêm em cada pedido, no envelope). Registrar depois de conhecer o
 * cliente não serviria: na era de 2025 a fábrica cria o servidor antes do `initialize`. Nada é ligado ou desligado no
 * registro, então o SDK não manda `notifications/tools/list_changed`.
 *
 * Mecanismo: o SDK não tem filtro de lista; o handler que ele montou é pego pelo `_getRequestHandler` (protegido) e
 * embrulhado. Se o SDK mudar e o método sumir, o servidor não sobe (o autoteste e a suíte pegam).
 */
export function esconderSemFormulario(server: McpServer): void {
  const protocolo = server.server as unknown as { _getRequestHandler?: (metodo: string) => HandlerDaLista | undefined };
  const original = protocolo._getRequestHandler?.call(server.server, "tools/list");
  if (typeof original !== "function") throw new Error("O SDK do MCP não expôs o handler de tools/list: não dá para esconder as ações num app sem formulário.");
  server.server.setRequestHandler("tools/list", async (pedido, mcp) => {
    const lista = await original(pedido, mcp);
    if (comCartaoSemFormulario.has(server) || clienteTemFormulario(server, mcp)) return lista as never;
    return { ...lista, tools: lista.tools.filter((t) => !escondidaSemFormulario(t.name)) } as never;
  });
}

/**
 * 0.6.0: esta ferramenta, chamada agora, cairia no "Bloqueado" do app sem formulário? Para as que não passam por
 * `registrarEscrita` (o envio em massa autorizado). Os testes que liberam o cartão sem formulário também liberam aqui.
 */
export function bloqueadaSemFormulario(server: McpServer, mcp: ServerContext, nome: string): boolean {
  return escondidaSemFormulario(nome) && !clienteTemFormulario(server, mcp) && !comCartaoSemFormulario.has(server);
}

/** 0.5.0: a volta de um formulário nesta chamada (`requestState` e `inputResponses`), se houver. Vem do protocolo, nunca dos argumentos. */
export function retornoDoFormulario(mcp: ServerContext): RetornoDoFormulario | undefined {
  let estado: unknown;
  try {
    estado = mcp.mcpReq.requestState?.();
  } catch {
    estado = undefined;
  }
  const respostas = mcp.mcpReq.inputResponses;
  if (typeof estado !== "string" && respostas === undefined) return undefined;
  return { ...(typeof estado === "string" ? { estado } : {}), ...(respostas !== undefined ? { respostas } : {}) };
}

/** 0.5.0: o hash da chamada (ferramenta e argumentos já validados): a resposta de um formulário só vale para a mesma chamada. */
function hashDaChamada(nome: string, args: unknown): string {
  return createHash("sha256").update(JSON.stringify([nome, args])).digest("hex");
}

function registrar<Entrada extends StandardSchemaWithJSON, Saida extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  definicao: DefinicaoFerramenta<Entrada, Saida>,
  annotations: ToolAnnotations,
  manipulador: Manipulador<Entrada>,
  meta?: Record<string, unknown>,
  /** Escrita que abre formulário: sem `conta` e com várias contas, abre antes o formulário "Em qual conta?". */
  escritaComFormulario = false,
  /** Checagem prévia opcional da ferramenta: roda antes de abrir "Em qual conta?" e, se lançar, recusa na hora (nada é perguntado). */
  antes?: (base: Contexto) => Promise<void>,
): RegisteredTool {
  if (!nome.startsWith("ig_")) throw new Error(`Ferramenta ${nome} sem o prefixo ig_.`);
  const comConta = !FERRAMENTAS_SEM_PARAMETRO_CONTA.has(nome);
  const semHora: Manipulador<Entrada> = async (args, mcp) => {
    try {
      // 0.10.0: a conta da chamada. Sem o parâmetro (as poucas ferramentas de FERRAMENTAS_SEM_PARAMETRO_CONTA), o Contexto geral.
      if (!comConta) return await manipulador(args, mcp, contextos.get(server) as Contexto);
      const base = contextoDe(server);
      const pedida = typeof (args as { conta?: unknown }).conta === "string" ? ((args as { conta: string }).conta as string) : undefined;
      let escolhida: ContaDoRegistro | undefined;
      let daChamada: Contexto | undefined;
      const retorno = escritaComFormulario ? retornoDoFormulario(mcp) : undefined;
      if (escritaComFormulario && retorno?.estado !== undefined && !ehEstadoDaEscolha(retorno.estado)) {
        // A volta do formulário principal: o pedido já sabe de qual conta é (a volta pode chegar sem `conta`).
        const id = idDoEstadoDoFormulario(retorno.estado);
        const contaId = id ? contasDosPedidos.get(base)?.get(id) : undefined;
        escolhida = contaId ? base.contas.contas.find((c) => c.id === contaId) : undefined;
        if (escolhida) daChamada = derivarContexto(base, escolhida);
        else if (pedida === undefined) daChamada = base;
      }
      if (!daChamada) {
        const e = await escolherConta(base.contas, pedida);
        if ("conta" in e) escolhida = e.conta;
        else if (escritaComFormulario && e.perguntar.length > 1 && clienteTemFormulario(server, mcp)) {
          const estado = `${PREFIXO_DA_ESCOLHA}${hashDaChamada(nome, args).slice(0, 32)}`;
          if (retorno?.estado !== estado) {
            // Checagem prévia da ferramenta (ex.: o Worker de ig_agendar): recusa antes de perguntar à toa.
            await antes?.(base);
            return formularioDeConta(e.perguntar, estado, base.contas);
          }
          const r = inputResponse(retorno.respostas, CHAVE_DA_ESCOLHA);
          if (r.kind !== "elicit" || r.action !== "accept") {
            const quem = r.kind === "elicit" && r.action === "decline" ? "recusou" : "fechou";
            return { content: [{ type: "text", text: `O dono da conta ${quem} a pergunta "Em qual conta?". Nada foi feito. Não chame de novo, a não ser que ele peça.` }], structuredContent: { estado: quem === "recusou" ? "recusado" : "fechado" } };
          }
          const escolha = (r.content as { conta?: unknown } | undefined)?.conta;
          escolhida = e.perguntar.find((c) => rotuloDaConta(base.contas, c) === escolha || arrobaOuId(c) === escolha);
          if (!escolhida) throw new Error("A conta escolhida não está entre as opções. Nada foi feito.");
        } else throw new Error(e.erro);
        daChamada = derivarContexto(base, escolhida!);
      }
      // 0.10.1: o objeto (mídia ou comentário) é da conta pedida? Leitura de objeto de outra conta conectada sai com o rótulo da dona; escrita é recusada.
      // A volta de um formulário já foi conferida na chamada que o abriu.
      if (escolhida && !(escritaComFormulario && retorno?.estado !== undefined && !ehEstadoDaEscolha(retorno.estado))) {
        const dona = await conferirDonoDoObjeto(base, daChamada, nome, args, escolhida, mcp.mcpReq.signal);
        if (dona) {
          escolhida = dona;
          daChamada = derivarContexto(base, dona);
        }
      }
      const resultado = await manipulador(args, mcp, daChamada);
      if (escolhida && escritaComFormulario) lembrarConta(base, resultado, escolhida);
      return comIdentificacaoDaConta(resultado, base, escolhida);
    } catch (erro) {
      return respostaErro(erro);
    }
  };
  // 0.10.0: toda hora ISO do resultado ganha a versão local (o manipulador não precisa saber).
  const envolvido: Manipulador<Entrada> = async (args, mcp, ctx) => comHoraLocal(await semHora(args, mcp, ctx));
  const comIdent = comConta ? comIdentificacaoNaSaida(definicao.outputSchema) : definicao.outputSchema;
  const saida = comIdent ? (comHorasNoEsquema(comIdent as unknown as z.ZodType, true) as unknown as Saida) : comIdent;
  return server.registerTool<Saida, Entrada>(
    nome,
    { ...definicao, ...(saida ? { outputSchema: saida } : {}), ...(comConta ? { inputSchema: comParametroConta(definicao.inputSchema, nome) } : {}), annotations: { title: definicao.title, ...annotations }, ...(meta ? { _meta: meta } : {}) },
    // O tipo condicional do SDK não se resolve com Entrada genérica; o formato é o mesmo.
    envolvido as ToolCallback<Entrada>,
  );
}

/** Ferramenta de leitura: livre, sem confirmação. */
export function registrarLeitura<Entrada extends StandardSchemaWithJSON, Saida extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  definicao: DefinicaoFerramenta<Entrada, Saida>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, ANOTACOES_LEITURA, manipulador);
}

/** 0.10.2: o que `ig_previa` precisa de cada escrita: o esquema dos dados e o manipulador (a validação e a montagem da prévia). */
export interface EscritaGuardada {
  inputSchema: StandardSchemaWithJSON;
  manipulador: (args: never, mcp: ServerContext, escrever: Escrever, ctx: Contexto) => Promise<CallToolResult>;
}
const escritasRegistradas = new WeakMap<McpServer, Map<string, EscritaGuardada>>();

/** A escrita registrada com este nome neste servidor (para `ig_previa`). */
export function escritaRegistrada(server: McpServer, nome: string): EscritaGuardada | undefined {
  return escritasRegistradas.get(server)?.get(nome);
}

/**
 * Ferramenta de escrita. O manipulador recebe, como 3º argumento, `escrever(ferramenta, corpo, montarPrevia, enviar)`:
 * ele cria o pedido, mostra a prévia e só envia depois do sim do dono da conta (ficha 03).
 * 0.5.0: o "sim" é pedido, nesta ordem, no formulário do app (se o app o declara), no cartão (se declara tela) ou na
 * janela do Mac. A volta de um formulário (com `requestState`) não roda a ferramenta de novo: vai direto ao pedido.
 * Toda ferramenta de escrita aponta para a tela de confirmação (`_meta.ui.resourceUri`), em qualquer app.
 * O servidor não sobe se uma ferramenta que usa `escrever` ficar fora de FERRAMENTAS_COM_FORMULARIO (ou de
 * FERRAMENTAS_SO_COM_FORMULARIO, as que só existem com formulário, como o lote).
 */
export function registrarEscrita<Entrada extends StandardSchemaWithJSON, Saida extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  tipo: TipoEscrita,
  definicao: DefinicaoFerramenta<Entrada, Saida>,
  manipulador: (args: StandardSchemaWithJSON.InferOutput<Entrada>, mcp: ServerContext, escrever: Escrever, ctx: Contexto) => Promise<CallToolResult>,
  /** Checagem prévia opcional, feita antes da pergunta "Em qual conta?" (só roda quando a pergunta ia abrir). */
  antes?: (base: Contexto) => Promise<void>,
): RegisteredTool {
  // Toda ação nova que pede o "sim" entra na lista do formulário: nenhuma fica num caminho esquecido.
  // (Nome sem o prefixo ig_ cai na recusa de `registrar`, que vem primeiro nas mensagens.)
  if (nome.startsWith("ig_") && !ferramentaTemFormulario(nome)) throw new Error(`Ferramenta ${nome} pede confirmação e não está em FERRAMENTAS_COM_FORMULARIO.`);
  // 0.10.2: `ig_previa` roda a mesma validação desta escrita (o mesmo manipulador), só que no lugar do formulário sobe a página de prévia.
  let guardadas = escritasRegistradas.get(server);
  if (!guardadas) escritasRegistradas.set(server, (guardadas = new Map()));
  guardadas.set(nome, { inputSchema: definicao.inputSchema, manipulador: manipulador as EscritaGuardada["manipulador"] });
  return registrar(
    server,
    nome,
    definicao,
    anotacoesEscrita(tipo),
    (args, mcp, ctx) => {
      const formulario = { argumentos: hashDaChamada(nome, args) };
      // 0.10.2: `previa_id` (de `ig_previa`) é só do conector: entra no hash da chamada, mas o manipulador não o vê.
      const { previa_id: previaId, ...semPrevia } = args as { previa_id?: unknown } & Record<string, unknown>;
      const argsDoManipulador = (typeof previaId === "string" ? semPrevia : args) as typeof args;
      // A volta de um formulário não roda a ferramenta de novo: vai ao pedido guardado (a resposta nunca é argumento do modelo).
      const retorno = retornoDoFormulario(mcp);
      if (retorno?.estado !== undefined && !ehEstadoDaEscolha(retorno.estado)) {
        // 0.10.0: o formulário voltou (aceito, recusado ou fechado): a prévia visual, se houver, fecha.
        const doFormulario = retorno.estado;
        return responderFormulario(ctx.pedidos, nome, formulario, retorno).finally(() => fecharPreviaDoPedido(ctx, idDoEstadoDoFormulario(doFormulario)));
      }
      const temFormulario = clienteTemFormulario(server, mcp);
      // 0.5.0: as onze ações não rodam num app sem formulário (nem a leitura que a prévia faria): "Bloqueado", sem pedido, cartão nem janela.
      if (!temFormulario && escondidaSemFormulario(nome) && !comCartaoSemFormulario.has(server)) return Promise.resolve(respostaErro(mensagemSemFormulario(nome, ctx.config.contaId)));
      const montar = (dep: Contexto): EscreverBase => (ferramenta, corpo, montarPrevia, enviar, edicao) =>
        executarEscrita(dep, () => clienteTemTela(server, mcp), ferramenta, corpo, montarPrevia, enviar, edicao, temFormulario ? formulario : undefined);
      const escrever: Escrever = Object.assign(montar(ctx), { comContexto: montar });
      if (typeof previaId !== "string") return manipulador(argsDoManipulador, mcp, escrever, ctx);
      // Com `previa_id`: a prévia tem de estar aberta e ser desta escrita. A foto que ela já subiu e conferiu não sobe de novo, e a página
      // fecha quando o formulário voltar.
      const entrada = acharPrevia(ctx.pedidos, previaId);
      if (!entrada) return Promise.resolve(respostaErro(`A prévia ${previaId} não está mais aberta (ela dura 10 minutos ou até a escrita voltar do formulário) ou não existe. Chame ig_previa de novo com os mesmos dados, ou chame ${nome} sem previa_id. Nada foi enviado.`));
      if (entrada.ferramenta !== nome) return Promise.resolve(respostaErro(`A prévia ${previaId} é de ${entrada.ferramenta}, não de ${nome}. Chame ig_previa com os dados desta escrita. Nada foi enviado.`));
      return daChamada.run({ modo: "escrita", coleta: entrada, entrada }, () => manipulador(argsDoManipulador, mcp, escrever, ctx));
    },
    // O lote (só formulário) não tem cartão: não aponta para a tela.
    soComFormulario(nome) ? undefined : metaDaTela(),
    true,
    antes,
  );
}

/**
 * Escrita que dá para desfazer (spec 3.6: reagir a DM, esconder comentário...): vai direto, sem prévia nem tela,
 * mas com as anotações de escrita. Quem a usa grava a ação no registro (`ctx.registro`).
 */
export function registrarEscritaDireta<Entrada extends StandardSchemaWithJSON, Saida extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  tipo: TipoEscrita,
  definicao: DefinicaoFerramenta<Entrada, Saida>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, anotacoesEscrita(tipo), manipulador);
}

/** Ferramenta que apoia a confirmação (ig_confirmar, cancelar): não é leitura, mas também não abre tela de prévia. */
export function registrarApoioDeConfirmacao<Entrada extends StandardSchemaWithJSON, Saida extends StandardSchemaWithJSON>(
  server: McpServer,
  nome: string,
  anotacoes: ToolAnnotations,
  visibilidade: MetaDeTela["visibility"] | undefined,
  definicao: DefinicaoFerramenta<Entrada, Saida>,
  manipulador: Manipulador<Entrada>,
): RegisteredTool {
  return registrar(server, nome, definicao, anotacoes, manipulador, visibilidade ? metaDaTela(visibilidade) : undefined);
}

export interface PaginaNoTeto<R> {
  dados: R;
  texto: string;
  /** Quantos itens foram devolvidos (pode ser menos que o limite pedido, por causa do teto). */
  quantidade: number;
  /** true quando o teto obrigou a devolver menos itens. */
  reduzida: boolean;
}

/**
 * Busca uma página e respeita o teto de caracteres devolvendo MENOS itens (nunca cortando texto).
 * Quando a página passa do teto, pede de novo à Meta com um limite menor, para que o
 * cursor `proximo` aponte exatamente para o primeiro item que ficou de fora.
 */
export async function paginaNoTeto<T, R extends Record<string, unknown>>(
  limite: number,
  buscar: (limite: number) => Promise<Pagina<T>>,
  montar: (pagina: Pagina<T>) => R,
  teto: number = LIMITE_CARACTERES,
): Promise<PaginaNoTeto<R>> {
  let atual = limite;
  let reduzida = false;
  for (;;) {
    const pagina = await buscar(atual);
    const dados = montar(pagina);
    const texto = JSON.stringify(dados, null, 2);
    if (texto.length <= teto || pagina.itens.length <= 1) {
      return { dados, texto, quantidade: pagina.itens.length, reduzida };
    }
    atual = Math.max(1, Math.ceil(pagina.itens.length / 2));
    reduzida = true;
  }
}
