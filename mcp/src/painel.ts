// 0.10.0: o painel de quem cuida de vários clientes: numa chamada, o que pede ação em cada conta (DMs e comentários sem resposta,
// token caído), agrupado por cliente como `ig_contas`. Só leitura. O resultado fica guardado por 5 minutos; com muitas contas, lê
// poucas por vez e passa pelo espaçador de leitura; conta que falha vira uma linha com o motivo, sem derrubar o painel.

import { derivarContexto, type ContaDoRegistro } from "./contas.ts";
import type { Contexto } from "./contexto.ts";
import { ErroGraph } from "./erros.ts";
import { calcularJanela, CAMPOS_CONVERSA, type ConversaCrua, type MensagemCrua } from "./janela.ts";
import { temFicha } from "./ficha.ts";
import { listarAgendamentos, opcoesDoWorker } from "./agendamento.ts";
import { FRASE_WORKER_SEM_ROTAS_DE_AGENDAMENTO, lerEstadoDoWorker } from "./regras.ts";
import { avisoDeWorkerAtrasado } from "./versao-do-worker.ts";
import { ErroDoWebhook } from "./webhook-fila.ts";
import { limpar } from "./segredos.ts";

/** O resultado fica guardado por 5 minutos (`atualizar: true` força uma leitura nova). */
export const VALIDADE_DO_PAINEL_MS = 5 * 60_000;
/** Quantas contas se leem ao mesmo tempo (o espaçador de leitura ainda põe as chamadas em fila). */
export const CONTAS_AO_MESMO_TEMPO = 3;
/** Conversas olhadas por conta: até 4 páginas de 50. Passando disso, o número vem como "pelo menos". */
export const PAGINAS_DE_DMS = 4;
/** Comentários: os 10 posts mais recentes, os últimos 7 dias. */
export const POSTS_DO_PAINEL = 10;
export const DIAS_DOS_COMENTARIOS = 7;

const CAMPOS_CONVERSA_COM_ULTIMA = `${CAMPOS_CONVERSA},messages.limit(1){id,created_time,from}`;

export interface ContaDoPainel {
  arroba: string | null;
  id: string;
  dms_sem_resposta?: number;
  comentarios_sem_resposta?: number;
  /** Verdadeiro quando o número é "pelo menos" (a leitura parou no teto de páginas). */
  dms_parcial?: boolean;
  comentarios_parcial?: boolean;
  token_caiu?: boolean;
  /** 0.10.0 (C2): posts agendados que saem nas próximas 24 h (só com o Worker que agenda ligado). */
  agendados_24h?: number;
  /** 0.10.0 (C2): posts agendados que não saíram, dos últimos 7 dias (o motivo está em ig_listar_agendados). */
  agendamentos_que_falharam?: number;
  /** Só quando nada da conta foi lido: o motivo. */
  erro?: string;
  /** Quando só uma parte falhou: o que ficou sem ler. */
  avisos?: string[];
  tem_ficha: boolean;
  em_dia: boolean;
}

export interface ClienteDoPainel {
  cliente: string;
  token: string;
  token_caiu: boolean;
  motivo?: string;
  /** 0.10.1: o token funciona mas não alcança conta nenhuma: o cliente está sem conta (problema, nunca "em dia"). */
  sem_conta?: boolean;
  /** 0.10.1: as contas (@ ou ID) que já estiveram conectadas e este token não devolve mais. */
  contas_que_sairam?: string[];
  contas: ContaDoPainel[];
}

export interface ResultadoDoPainel {
  gerado_em: string;
  do_cache: boolean;
  clientes: ClienteDoPainel[];
  total: { contas: number; dms: number; comentarios: number; com_pendencia: number; com_problema: number };
  frase: string;
  /** Só quando o Worker está ligado e a lista dos agendados não pôde ser lida: o painel sai sem eles, com este aviso. */
  aviso_dos_agendados?: string;
  /** 0.11.1: o Worker não traz versão ou é de uma versão menor que a do conector: publique-o de novo. */
  aviso_do_worker?: string;
}

const agoraDe = (base: Contexto): number => (base.agora ?? Date.now)();

const motivoCurto = (erro: unknown): string => {
  const texto = limpar(erro instanceof Error ? erro.message : String(erro));
  return (texto.split("\n")[0] ?? texto).trim();
};

const tokenCaiu = (erro: unknown): boolean => erro instanceof ErroGraph && erro.code === 190;

function milissegundos(data: unknown): number | null {
  if (typeof data !== "string") return null;
  const ms = Date.parse(data.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(ms) ? null : ms;
}

async function contarDms(ctx: Contexto, signal: AbortSignal | undefined, agora: number): Promise<{ n: number; parcial: boolean }> {
  let n = 0;
  let depois: string | null = null;
  for (let pagina = 0; pagina < PAGINAS_DE_DMS; pagina++) {
    await ctx.espacador.esperar(signal);
    const lida: { itens: Array<ConversaCrua & { messages?: { data?: MensagemCrua[] } }>; proximo: string | null } = await ctx.graph.pagina(`${ctx.config.contaId}/conversations`, { platform: "instagram", fields: CAMPOS_CONVERSA_COM_ULTIMA }, 50, depois, { signal });
    for (const c of lida.itens) {
      const ultima = Array.isArray(c.messages?.data) ? c.messages.data[0] : undefined;
      // Conversa sem a outra pessoa (perfil apagado ou que a Meta não mostra) não tem para quem responder: não conta como pendência.
      const temPessoa = (c.participants?.data ?? []).some((p) => typeof p.id === "string" && p.id !== ctx.config.contaId);
      if (temPessoa && ultima && calcularJanela([ultima], ctx.config.contaId, agora).aberta) n++;
    }
    depois = lida.proximo;
    if (depois === null) return { n, parcial: false };
  }
  return { n, parcial: true };
}

interface ComentarioCru {
  id?: string;
  username?: string;
  timestamp?: string;
  hidden?: boolean;
  replies?: { data?: Array<{ username?: string }>; paging?: { next?: string } };
}

async function contarComentarios(ctx: Contexto, signal: AbortSignal | undefined, agora: number): Promise<{ n: number; parcial: boolean }> {
  if (!ctx.conta.arroba) {
    await ctx.espacador.esperar(signal);
    const eu = await ctx.graph.get<{ username?: unknown }>(ctx.config.contaId, { fields: "username" }, { signal });
    if (typeof eu.username === "string" && eu.username !== "") ctx.conta.arroba = eu.username;
  }
  const meu = ctx.conta.arroba?.toLowerCase() ?? null;
  const desde = agora - DIAS_DOS_COMENTARIOS * 86_400_000;
  await ctx.espacador.esperar(signal);
  const posts = await ctx.graph.pagina<{ id?: string; comments_count?: number }>(`${ctx.config.contaId}/media`, { fields: "id,comments_count" }, POSTS_DO_PAINEL, null, { signal });
  let n = 0;
  let parcial = false;
  for (const post of posts.itens) {
    if (!post.id || post.comments_count === 0) continue;
    await ctx.espacador.esperar(signal);
    const lida = await ctx.graph.pagina<ComentarioCru>(`${post.id}/comments`, { fields: "id,username,timestamp,hidden,replies{username}" }, 50, null, { signal });
    if (lida.proximo !== null) parcial = true;
    for (const c of lida.itens) {
      const quando = milissegundos(c.timestamp);
      if (quando === null || quando < desde || c.hidden === true) continue;
      if (meu !== null && c.username?.toLowerCase() === meu) continue;
      // Já respondido pela conta; com a lista de respostas cortada, não dá para afirmar que falta resposta.
      if (meu !== null && (c.replies?.data ?? []).some((r) => r.username?.toLowerCase() === meu)) continue;
      if (c.replies?.paging?.next) continue;
      n++;
    }
  }
  return { n, parcial };
}

async function lerConta(base: Contexto, c: ContaDoRegistro, signal: AbortSignal | undefined, agora: number): Promise<Omit<ContaDoPainel, "tem_ficha">> {
  const ctx = derivarContexto(base, c);
  const conta: Omit<ContaDoPainel, "tem_ficha"> = { arroba: c.conta.arroba, id: c.id, em_dia: true };
  const avisos: string[] = [];
  const falhas: unknown[] = [];
  try {
    const d = await contarDms(ctx, signal, agora);
    conta.dms_sem_resposta = d.n;
    if (d.parcial) conta.dms_parcial = true;
  } catch (erro) {
    falhas.push(erro);
    avisos.push(`DMs: ${motivoCurto(erro)}`);
  }
  try {
    const k = await contarComentarios(ctx, signal, agora);
    conta.comentarios_sem_resposta = k.n;
    if (k.parcial) conta.comentarios_parcial = true;
  } catch (erro) {
    falhas.push(erro);
    avisos.push(`comentários: ${motivoCurto(erro)}`);
  }
  conta.arroba = c.conta.arroba;
  if (falhas.some(tokenCaiu)) conta.token_caiu = true;
  if (falhas.length === 2) conta.erro = avisos[0]!.replace(/^[^:]+: /, "");
  else if (avisos.length > 0) conta.avisos = avisos;
  conta.em_dia = falhas.length === 0 && (conta.dms_sem_resposta ?? 0) === 0 && (conta.comentarios_sem_resposta ?? 0) === 0;
  return conta;
}

/** Os posts agendados que saem nas próximas 24 h e os que falharam nos últimos 7 dias, por conta. Nunca derruba o painel. */
async function lerAgendadosDoWorker(base: Contexto, signal: AbortSignal | undefined, agora: number): Promise<{ porConta: Map<string, { proximas24h: number; falharam: number }>; aviso?: string; avisoDoWorker?: string }> {
  const porConta = new Map<string, { proximas24h: number; falharam: number }>();
  try {
    const web = base.webhook ? await base.webhook.resolver() : ({ estado: "nao_configurado" } as const);
    if (web.estado !== "ok") return { porConta };
    const opcoes = opcoesDoWorker(base, signal);
    // Um Worker de antes do agendamento não tem a lista: o painel segue sem ela, sem aviso (quem não agenda não precisa saber).
    const estado = await lerEstadoDoWorker(web, opcoes);
    const atrasado = avisoDeWorkerAtrasado(estado.versao);
    const avisoDoWorker = atrasado ? { avisoDoWorker: atrasado } : {};
    if (estado.agendamento !== true) return { porConta, ...avisoDoWorker };
    for (const a of await listarAgendamentos(web, {}, opcoes)) {
      const quando = Date.parse(a.quando);
      const dele = porConta.get(a.conta) ?? { proximas24h: 0, falharam: 0 };
      if ((a.estado === "agendado" || a.estado === "processando") && quando >= agora - 3_600_000 && quando <= agora + 24 * 3_600_000) dele.proximas24h++;
      if (a.estado === "falhou" && quando >= agora - 7 * 86_400_000) dele.falharam++;
      porConta.set(a.conta, dele);
    }
    return { porConta, ...avisoDoWorker };
  } catch (erro) {
    // Worker que nem tem as rotas (404): a frase é a do agendamento, não a das regras.
    if (erro instanceof ErroDoWebhook && erro.status === 404) return { porConta: new Map(), aviso: `Não consegui ler os agendados do Worker (${FRASE_WORKER_SEM_ROTAS_DE_AGENDAMENTO}).` };
    return { porConta: new Map(), aviso: `Não consegui ler os agendados do Worker (${motivoCurto(erro)}).` };
  }
}

/** Lê `itens` com no máximo `limite` ao mesmo tempo, mantendo a ordem. */
async function emLotes<T, R>(itens: readonly T[], limite: number, fazer: (item: T) => Promise<R>): Promise<R[]> {
  const saida = new Array<R>(itens.length);
  let proximo = 0;
  const operario = async () => {
    for (;;) {
      const i = proximo++;
      if (i >= itens.length) return;
      saida[i] = await fazer(itens[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, operario));
  return saida;
}

const plural = (n: number, um: string, varios: string, parcial = false): string => `${n}${parcial ? "+" : ""} ${n === 1 && !parcial ? um : varios}`;

/** O que pede ação numa conta, em pedaços curtos ("4 DMs", "12 comentários", "token caiu"). Vazio = em dia. */
function pendencias(c: ContaDoPainel): string[] {
  if (c.token_caiu) return ["token caiu"];
  if (c.erro) return [`não consegui ler (${c.erro})`];
  const partes: string[] = [];
  if (c.dms_sem_resposta) partes.push(plural(c.dms_sem_resposta, "DM", "DMs", c.dms_parcial));
  if (c.comentarios_sem_resposta) partes.push(plural(c.comentarios_sem_resposta, "comentário", "comentários", c.comentarios_parcial));
  if (c.agendamentos_que_falharam) partes.push(plural(c.agendamentos_que_falharam, "agendamento falhou", "agendamentos falharam"));
  for (const aviso of c.avisos ?? []) partes.push(`não li ${aviso.split(":")[0]}`);
  return partes;
}


/** O que mudou do lado da Meta num cliente (sem conta, conta que saiu), em pedaços curtos. */
function problemasDeConta(cl: ClienteDoPainel): string[] {
  const partes: string[] = [];
  if (cl.sem_conta) partes.push(`sem conta (o ${cl.token} não alcança mais nenhuma conta)`);
  const sairam = cl.contas_que_sairam ?? [];
  if (sairam.length === 1) partes.push(`a ${sairam[0]!.startsWith("@") ? sairam[0] : `conta ${sairam[0]}`} saiu do ${cl.token}`);
  else if (sairam.length > 1) partes.push(`${sairam.slice(0, -1).join(", ")} e ${sairam.at(-1)} saíram do ${cl.token}`);
  return partes;
}

/** Uma linha por cliente, só com o que pede ação: "Loja da Ana: 4 DMs, 12 comentários · Studio Mia: token caiu · Pet Shop Zé: em dia". */
export function fraseDoPainel(clientes: readonly ClienteDoPainel[]): string {
  if (clientes.length === 0) return "Nenhuma conta conectada.";
  return clientes
    .map((cl) => {
      if (cl.token_caiu && cl.contas.length === 0) return `${cl.cliente}: token caiu`;
      const dePerdas = problemasDeConta(cl);
      const comPendencia = cl.contas.map((c) => ({ c, partes: pendencias(c) })).filter((x) => x.partes.length > 0);
      const agendados = cl.contas.reduce((s, c) => s + (c.agendados_24h ?? 0), 0);
      const aAgendar = agendados > 0 ? [`${plural(agendados, "agendado", "agendados")} nas 24 h`] : [];
      // Cliente sem conta, ou com conta que saiu, nunca é "em dia".
      if (comPendencia.length === 0) return `${cl.cliente}: ${(dePerdas.length > 0 ? [dePerdas.join("; "), ...aAgendar] : ["em dia", ...aAgendar]).join(", ")}`;
      // O que está agendado para as próximas 24 h é informação, não pendência: vai no fim da linha.
      const fim = dePerdas.length > 0 ? `; ${dePerdas.join("; ")}` : "";
      if (cl.contas.length === 1) return `${cl.cliente}: ${[...comPendencia[0]!.partes, ...aAgendar].join(", ")}${fim}`;
      return `${cl.cliente}: ${comPendencia.map((x) => `${x.c.arroba ? `@${x.c.arroba}` : x.c.id} ${x.partes.join(", ")}`).join("; ")}${aAgendar.length > 0 ? `; ${aAgendar[0]}` : ""}${fim}`;
    })
    .join(" · ");
}

interface Guardado {
  em: number;
  assinatura: string;
  resultado: ResultadoDoPainel;
}
const guardados = new WeakMap<Contexto, Guardado>();

export const esquecerPainel = (base: Contexto): void => {
  guardados.delete(base);
};

const comFichaAtual = (base: Contexto, r: ResultadoDoPainel, doCache: boolean): ResultadoDoPainel => ({
  ...r,
  do_cache: doCache,
  clientes: r.clientes.map((cl) => ({ ...cl, contas: cl.contas.map((c) => ({ ...c, tem_ficha: temFicha(base, c.id) })) })),
});

export async function lerPainel(base: Contexto, opcoes: { atualizar?: boolean; signal?: AbortSignal } = {}): Promise<ResultadoDoPainel> {
  const registro = base.contas;
  await registro.atualizar();
  const agora = agoraDe(base);
  // A assinatura inclui o nome de cada cliente e as contas que saíram: renomear na página ou perder uma conta refaz o painel.
  const assinatura = JSON.stringify([registro.contas.map((c) => c.id), registro.tokens.map((t) => [t.posicao, t.ok, t.contas.length, registro.nomeDoCliente(t)]), registro.contasQueSairam().map((c) => c.id)]);
  const guardado = guardados.get(base);
  if (!opcoes.atualizar && guardado && guardado.assinatura === assinatura && agora - guardado.em < VALIDADE_DO_PAINEL_MS) return comFichaAtual(base, guardado.resultado, true);

  const lidas = new Map<string, Omit<ContaDoPainel, "tem_ficha">>();
  await emLotes(registro.contas, CONTAS_AO_MESMO_TEMPO, async (c) => {
    lidas.set(c.id, await lerConta(base, c, opcoes.signal, agora));
  });
  // 0.10.0 (C2): o que está agendado no Worker, por conta (só se ele está ligado e agenda).
  const agendados = await lerAgendadosDoWorker(base, opcoes.signal, agora);
  for (const [id, conta] of lidas) {
    const dele = agendados.porConta.get(id);
    if (!dele) continue;
    if (dele.proximas24h > 0) conta.agendados_24h = dele.proximas24h;
    if (dele.falharam > 0) {
      conta.agendamentos_que_falharam = dele.falharam;
      conta.em_dia = false;
    }
  }

  const saidas = registro.contasQueSairam();
  const clientes: ClienteDoPainel[] = registro.tokens.map((t) => {
    const contas = registro.contas.filter((c) => c.indiceDoToken === t.posicao - 1).map((c) => ({ ...lidas.get(c.id)!, arroba: c.conta.arroba, tem_ficha: false }));
    const caiu = !t.ok || (contas.length > 0 && contas.every((c) => c.token_caiu));
    const sairam = saidas.filter((s) => s.token === t.posicao).map((s) => (s.arroba ? `@${s.arroba}` : s.id));
    return {
      cliente: registro.nomeDoCliente(t),
      token: `token ${t.posicao}`,
      token_caiu: caiu,
      ...(!t.ok && t.motivo ? { motivo: t.motivo } : {}),
      ...(t.ok && contas.length === 0 ? { sem_conta: true } : {}),
      ...(sairam.length > 0 ? { contas_que_sairam: sairam } : {}),
      contas,
    };
  });
  const todas = clientes.flatMap((cl) => cl.contas);
  const resultado: ResultadoDoPainel = {
    gerado_em: new Date(agora).toISOString(),
    do_cache: false,
    clientes,
    total: {
      contas: registro.contas.length,
      dms: todas.reduce((s, c) => s + (c.dms_sem_resposta ?? 0), 0),
      comentarios: todas.reduce((s, c) => s + (c.comentarios_sem_resposta ?? 0), 0),
      com_pendencia: clientes.filter((cl) => cl.contas.some((c) => !c.em_dia && !c.token_caiu && !c.erro)).length,
      com_problema: clientes.filter((cl) => cl.token_caiu || cl.sem_conta || (cl.contas_que_sairam?.length ?? 0) > 0 || cl.contas.some((c) => c.token_caiu || c.erro)).length,
    },
    frase: fraseDoPainel(clientes),
    ...(agendados.aviso ? { aviso_dos_agendados: agendados.aviso } : {}),
    ...(agendados.avisoDoWorker ? { aviso_do_worker: agendados.avisoDoWorker } : {}),
  };
  guardados.set(base, { em: agora, assinatura, resultado });
  return comFichaAtual(base, resultado, false);
}

