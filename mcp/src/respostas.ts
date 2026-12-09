// Ajudantes comuns a todas as ferramentas:
// - registrarLeitura / registrarEscrita, que já põem as anotações;
// - respostaJson: structuredContent + o mesmo JSON em texto;
// - paginaNoTeto: teto de 25.000 caracteres, devolvendo menos itens e o cursor do próximo;
// - todo erro vira resultado `isError` com texto limpo de segredos.

import { CLIENT_CAPABILITIES_META_KEY, type CallToolResult, type ClientCapabilities, type McpServer, type RegisteredTool, type ServerContext, type StandardSchemaWithJSON, type ToolAnnotations, type ToolCallback } from "@modelcontextprotocol/server";
import { getUiCapability } from "@modelcontextprotocol/ext-apps/server";
import { createHash } from "node:crypto";
import * as z from "zod/v4";
import { contextoDaConta, contextoDaPrimeiraConta } from "./contas.ts";
import type { RetornoDoFormulario } from "./confirmacao.ts";
import type { Contexto } from "./contexto.ts";
import { escondidaSemFormulario, executarEscrita, soComFormulario, ferramentaTemFormulario, mensagemSemFormulario, responderFormulario, URI_TELA, type Escrever } from "./escrita.ts";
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
 * 0.10.0: as ferramentas que NÃO levam o parâmetro `conta`: a que lista as contas, o estado dos tokens, o caminho de reserva do cartão (o
 * pedido já sabe de qual conta é) e a autorização em massa, que é uma só para todas as contas (ig_autorizar_respostas tem `contas`;
 * ig_estado_da_autorizacao mostra a contagem de cada conta; ig_parar_autorizacao para tudo).
 */
export const FERRAMENTAS_SEM_PARAMETRO_CONTA: ReadonlySet<string> = new Set([
  "ig_contas",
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
]);

/**
 * 0.10.0: respostas automáticas, eventos e o token do webhook valem só para a primeira conta nesta etapa (o Worker serve uma conta). O
 * parâmetro `conta` é opcional (sem ele, a primeira); outra conta recusa com a frase de FRASE_SO_A_PRIMEIRA.
 */
export const FERRAMENTAS_SO_DA_PRIMEIRA_CONTA: ReadonlySet<string> = new Set([
  "ig_listar_regras",
  "ig_criar_regra",
  "ig_editar_regra",
  "ig_apagar_regra",
  "ig_pausar_regras",
  "ig_disparos_das_regras",
  "ig_enviar_token_ao_webhook",
  "ig_eventos_recebidos",
]);

const DESCRICAO_DO_PARAMETRO_CONTA = "@ ou ID da conta; obrigatório quando há mais de uma";
const DESCRICAO_DO_PARAMETRO_CONTA_DA_PRIMEIRA = "@ ou ID da conta; por enquanto só a primeira conta da lista funciona aqui (sem `conta`, é ela)";

/** O esquema da ferramenta com o parâmetro opcional `conta` a mais (o que sobra nos argumentos nunca chega a ser usado pelo manipulador). */
function comParametroConta<Entrada extends StandardSchemaWithJSON>(schema: Entrada, nome: string): Entrada {
  if (!(schema instanceof z.ZodObject)) return schema;
  const descricao = FERRAMENTAS_SO_DA_PRIMEIRA_CONTA.has(nome) ? DESCRICAO_DO_PARAMETRO_CONTA_DA_PRIMEIRA : DESCRICAO_DO_PARAMETRO_CONTA;
  return schema.safeExtend({ conta: z.string().max(100).optional().describe(descricao) }) as unknown as Entrada;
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
): RegisteredTool {
  if (!nome.startsWith("ig_")) throw new Error(`Ferramenta ${nome} sem o prefixo ig_.`);
  const comConta = !FERRAMENTAS_SEM_PARAMETRO_CONTA.has(nome);
  const envolvido: Manipulador<Entrada> = async (args, mcp) => {
    try {
      // 0.10.0: a conta da chamada. Sem o parâmetro (as poucas ferramentas de FERRAMENTAS_SEM_PARAMETRO_CONTA), o Contexto geral.
      const base = comConta ? contextoDe(server) : (contextos.get(server) as Contexto);
      const pedida = (args as { conta?: unknown }).conta;
      const daChamada = !comConta
        ? base
        : FERRAMENTAS_SO_DA_PRIMEIRA_CONTA.has(nome)
          ? await contextoDaPrimeiraConta(base, typeof pedida === "string" ? pedida : undefined)
          : await contextoDaConta(base, typeof pedida === "string" ? pedida : undefined);
      return await manipulador(args, mcp, daChamada);
    } catch (erro) {
      return respostaErro(erro);
    }
  };
  return server.registerTool<Saida, Entrada>(
    nome,
    { ...definicao, ...(comConta ? { inputSchema: comParametroConta(definicao.inputSchema, nome) } : {}), annotations: { title: definicao.title, ...annotations }, ...(meta ? { _meta: meta } : {}) },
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
): RegisteredTool {
  // Toda ação nova que pede o "sim" entra na lista do formulário: nenhuma fica num caminho esquecido.
  // (Nome sem o prefixo ig_ cai na recusa de `registrar`, que vem primeiro nas mensagens.)
  if (nome.startsWith("ig_") && !ferramentaTemFormulario(nome)) throw new Error(`Ferramenta ${nome} pede confirmação e não está em FERRAMENTAS_COM_FORMULARIO.`);
  return registrar(
    server,
    nome,
    definicao,
    anotacoesEscrita(tipo),
    (args, mcp, ctx) => {
      const formulario = { argumentos: hashDaChamada(nome, args) };
      // A volta de um formulário não roda a ferramenta de novo: vai ao pedido guardado (a resposta nunca é argumento do modelo).
      const retorno = retornoDoFormulario(mcp);
      if (retorno?.estado !== undefined) return responderFormulario(ctx.pedidos, nome, formulario, retorno);
      const temFormulario = clienteTemFormulario(server, mcp);
      // 0.5.0: as onze ações não rodam num app sem formulário (nem a leitura que a prévia faria): "Bloqueado", sem pedido, cartão nem janela.
      if (!temFormulario && escondidaSemFormulario(nome) && !comCartaoSemFormulario.has(server)) return Promise.resolve(respostaErro(mensagemSemFormulario(nome, ctx.config.contaId)));
      const escrever: Escrever = (ferramenta, corpo, montarPrevia, enviar, edicao) =>
        executarEscrita(ctx, () => clienteTemTela(server, mcp), ferramenta, corpo, montarPrevia, enviar, edicao, temFormulario ? formulario : undefined);
      return manipulador(args, mcp, escrever, ctx);
    },
    // O lote (só formulário) não tem cartão: não aponta para a tela.
    soComFormulario(nome) ? undefined : metaDaTela(),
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
