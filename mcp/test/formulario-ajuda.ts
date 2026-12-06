// Ajuda dos testes do formulário (0.5.0): um cliente MCP que declara formulário (elicitation, modo form), como a aba Code,
// e faz o papel do app. Nada de rede: o servidor roda em memória contra a Graph falsa (test/ajuda.ts).

import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { Contexto } from "../src/contexto.ts";
import { fabricaDeServidor, type RegistroExtra } from "../src/servidor.ts";

/** Capacidade de MCP Apps que o app do Claude declara. */
export const CAPACIDADE_DE_TELA = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
/** Capacidade de formulário que a aba Code declarou na prova do WhatsApp (`elicitation: {form: {}, url: {}}`; aqui só o form). */
export const CAPACIDADE_DE_FORMULARIO = { elicitation: { form: {} } };

/** O formulário que o servidor pediu ao cliente, como o app o recebe. */
export interface FormularioPedido {
  message: string;
  requestedSchema: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] };
}

/** O que o dono da conta faz no formulário. `sem_resposta`: o app nunca responde (o que a aba Code fez ao fechar). */
export type RespostaDoDono = { acao: "aceitar"; conteudo?: Record<string, unknown> } | { acao: "recusar" } | { acao: "fechar" } | { acao: "sem_resposta" };

export interface OpcoesClienteComFormulario {
  /** Declara MCP Apps (o cartão). Padrão: false. */
  comTela?: boolean;
  /** Declara formulário. Padrão: true. */
  comFormulario?: boolean;
  /**
   * Como o dono responde a cada formulário, pelo handler do SDK (padrão: aceitar como veio). Com ele, o cliente fala a
   * era de 2025 (o SDK pede o formulário no meio da chamada), a não ser que `moderno` diga o contrário.
   */
  aoFormulario?: (f: FormularioPedido) => RespostaDoDono | Promise<RespostaDoDono>;
  /** Fala a era de 2026 (fixa a versão). Padrão: sim, menos com `aoFormulario`. */
  moderno?: boolean;
  /** Na era de 2026, o cliente não responde sozinho: o teste faz o papel do app (ver `pedirFormulario`). Padrão: sim, sem `aoFormulario`. */
  manual?: boolean;
  /** Serve só a era de 2025 (um servidor ligado direto ao transporte: `IG_PROTOCOLO=2025`). */
  so2025?: boolean;
  extras?: readonly RegistroExtra[];
  /**
   * 0.5.1: mantém as onze ações na lista e rodando sem formulário (o cartão e a janela do Mac), a trava só dos testes
   * (`OpcoesServidor.cartaoSemFormulario`). Padrão: não (como o servidor de verdade: elas somem e respondem "Bloqueado").
   */
  cartaoSemFormulario?: boolean;
}

/** Os valores que o formulário já traz preenchidos (o `default` de cada campo). */
export function valoresPreenchidos(f: FormularioPedido): Record<string, unknown> {
  return Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
}

const clientesManuais = new WeakSet<Client>();

export type Cliente = Client;

export async function conectarComFormulario(
  ctx: Contexto,
  opcoes: OpcoesClienteComFormulario = {},
): Promise<{ cliente: Client; formularios: FormularioPedido[]; fechar(): Promise<void> }> {
  const fabrica = fabricaDeServidor(ctx, opcoes.extras, { pastaDoPerfil: join(tmpdir(), "ig-mcp-sem-perfil"), ...(opcoes.cartaoSemFormulario ? { cartaoSemFormulario: true } : {}) });
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  let alca: { close(): Promise<void> } | undefined;
  let servidor: { close(): Promise<void> } | undefined;
  if (opcoes.so2025) {
    servidor = fabrica();
    await (servidor as ReturnType<typeof fabrica>).connect(doServidor);
  } else {
    alca = serveStdio(fabrica, { transport: doServidor });
  }
  const comFormulario = opcoes.comFormulario ?? true;
  const padrao = opcoes.moderno === undefined && opcoes.aoFormulario === undefined && !opcoes.so2025;
  const moderno = opcoes.moderno ?? padrao;
  const manual = opcoes.manual ?? padrao;
  const capacidades = { ...(opcoes.comTela ? CAPACIDADE_DE_TELA : {}), ...(comFormulario ? CAPACIDADE_DE_FORMULARIO : {}) };
  const cliente = new Client(
    { name: "teste", version: "0.0.0" },
    {
      ...(Object.keys(capacidades).length > 0 ? { capabilities: capacidades } : {}),
      ...(moderno ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {}),
      ...(manual ? { inputRequired: { autoFulfill: false } } : {}),
    },
  );
  if (manual) clientesManuais.add(cliente);
  const formularios: FormularioPedido[] = [];
  if (comFormulario) {
    cliente.setRequestHandler("elicitation/create", async (pedido) => {
      const f = pedido.params as unknown as FormularioPedido;
      formularios.push(f);
      const r = opcoes.aoFormulario ? await opcoes.aoFormulario(f) : ({ acao: "aceitar" } as RespostaDoDono);
      if (r.acao === "aceitar") return { action: "accept", content: (r.conteudo ?? valoresPreenchidos(f)) as Record<string, string | number | boolean | string[]> };
      if (r.acao === "recusar") return { action: "decline" };
      if (r.acao === "fechar") return { action: "cancel" };
      return new Promise<never>(() => {});
    });
  }
  await cliente.connect(doCliente);
  return {
    cliente,
    formularios,
    fechar: async () => {
      await cliente.close();
      await servidor?.close();
      await alca?.close();
    },
  };
}

export type Resultado = {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  /** `input_required`: o formulário que a ferramenta devolve na era de 2026, com o teste no papel do app. */
  resultType?: string;
  inputRequests?: Record<string, { method?: string; params?: FormularioPedido }>;
  requestState?: string;
};

export const textoDe = (r: Resultado): string => (r.content ?? []).map((b) => b.text ?? "").join("\n");

/** Na era de 2026 todo resultado traz o `serverInfo` no `_meta`: o teste olha só o que a ferramenta pôs lá. */
function semServerInfo(r: Resultado): Resultado {
  const meta = r._meta;
  if (!meta || !("io.modelcontextprotocol/serverInfo" in meta)) return r;
  const { ["io.modelcontextprotocol/serverInfo"]: _, ...resto } = meta;
  const { _meta: __, ...semMeta } = r;
  return Object.keys(resto).length > 0 ? { ...semMeta, _meta: resto } : semMeta;
}

/** tools/call. No cliente manual, cru, com o `input_required` permitido (o teste faz o papel do app). */
export async function chamadaCrua(cliente: Client, params: Record<string, unknown>): Promise<Resultado> {
  if (!clientesManuais.has(cliente)) return semServerInfo((await cliente.callTool(params as { name: string; arguments?: Record<string, unknown> })) as unknown as Resultado);
  const r = (await (cliente as unknown as { request(r: unknown, o?: unknown): Promise<unknown> }).request({ method: "tools/call", params }, { allowInputRequired: true })) as Resultado;
  return semServerInfo(r);
}

export const chamar = (cliente: Client, nome: string, args: Record<string, unknown> = {}): Promise<Resultado> => chamadaCrua(cliente, { name: nome, arguments: args });

export const ehFormulario = (r: Resultado): boolean => r.resultType === "input_required";

/** O formulário que a ferramenta pediu (o corpo, `message`, e os campos, `requestedSchema`). */
export function formularioDe(r: Resultado): FormularioPedido {
  const f = r.inputRequests?.confirmar?.params;
  if (!ehFormulario(r) || !f) throw new Error(`sem formulário: ${JSON.stringify(r)}`);
  return f;
}

/** A resposta do dono no formato do protocolo. */
export const aceitar = (conteudo: Record<string, unknown>) => ({ confirmar: { action: "accept", content: conteudo } });
export const recusar = () => ({ confirmar: { action: "decline" } });
export const fechar = () => ({ confirmar: { action: "cancel" } });

/** A volta do formulário, como o app a monta: a mesma ferramenta, os mesmos argumentos, a resposta e o `requestState`. */
export function voltar(cliente: Client, nome: string, args: Record<string, unknown>, previa: Resultado, respostas?: Record<string, unknown>): Promise<Resultado> {
  return chamadaCrua(cliente, { name: nome, arguments: args, requestState: previa.requestState, ...(respostas ? { inputResponses: respostas } : {}) });
}

/** O id do pedido que um `requestState` cita (ig1.<id>.<segredo>). */
export const idDoPedido = (previa: Resultado): string => /^ig1\.([0-9a-f]{8})\./.exec(String(previa.requestState))![1]!;
