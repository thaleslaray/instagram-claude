// O publicador dos posts agendados (0.10.0, etapa C2). Roda a cada minuto (Cron Trigger, `scheduled` em index.ts): pega os agendados
// que já podem andar e leva cada um um passo adiante, sem nunca bloquear esperando a Meta.
//
//   agendado ──> cria o container ──> espera ficar pronto (FINISHED) ──> publica ──> publicado
//                 (carrossel: cria os filhos, espera, cria o pai, espera)
//
// - Foto: espera uns segundos na própria rodada e publica na hora. Vídeo (e o que não ficar pronto em ~10 s): guarda o estado e
//   confere de novo na rodada seguinte; a espera máxima é de 15 minutos.
// - Falhou (token, mídia, Meta): tenta de novo, no máximo 3 vezes, uma a cada 5 minutos. Depois marca "falhou" com o motivo.
// - A hora passou há mais de 1 hora (Worker fora do ar, por exemplo): não publica, marca "falhou: passou da hora".
// - Respeita 100 posts por 24 h por conta (o maior entre o que a Meta diz e o que o Worker mesmo publicou).
// - Rede que cai NA HORA de publicar não vira tentativa nova: o post pode ter saído, e repetir seria postar duas vezes.
// Nada daqui vai para o log além de contagens: nunca legenda, endereço de mídia, token nem @.

import { containerDoPedido, filhoDoCarrossel, paiDoCarrossel, type PedidoDePublicacao, traduzirStatusDoContainer } from "./agendamento.ts";
import type { Agendamento, Mudancas } from "./agendamentos-repositorio.ts";
import { agoraDe, resolverTokenDaConta, versaoDaGraph } from "./motor.ts";
import type { Env, PecaDaFila } from "./tipos.ts";

export const TENTATIVAS_MAXIMAS = 3;
export const INTERVALO_ENTRE_TENTATIVAS_MS = 5 * 60 * 1000;
export const ATRASO_MAXIMO_MS = 60 * 60 * 1000;
export const ESPERA_MAXIMA_DO_CONTAINER_MS = 15 * 60 * 1000;
export const COTA_DE_24H = 100;
const AGENDADOS_POR_RODADA = 10;
const ESPERAS_NA_RODADA_MS = [1_000, 1_000, 2_000, 2_000, 2_000, 2_000];
const VOLTAR_EM_MS = 30_000;
const TEMPO_DO_PEDIDO_MS = 20_000;

const esperarDeVerdade = (ms: number): Promise<void> => new Promise((pronto) => setTimeout(pronto, ms));

// ---- a hora no fuso de quem agendou (só para as frases do motivo) ----

const SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

export function horaNoFuso(ms: number, fuso: string): string {
  const dois = (n: number): string => String(n).padStart(2, "0");
  try {
    const partes: Record<string, string> = {};
    for (const p of new Intl.DateTimeFormat("en-US", { timeZone: fuso, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(ms))) partes[p.type] = p.value;
    const dia = Number(partes.day);
    const mes = Number(partes.month);
    const semana = SEMANA[new Date(Date.UTC(Number(partes.year), mes - 1, dia)).getUTCDay()]!;
    return `${semana} ${dois(dia)}/${dois(mes)} às ${dois(Number(partes.hour) % 24)}:${dois(Number(partes.minute))}`;
  } catch {
    return new Date(ms).toISOString();
  }
}

// ---- a conversa com a Graph ----

type RespostaDaGraph = { ok: true; dados: Record<string, unknown> } | { ok: false; motivo: string; ambiguo: boolean };

/** Frase curta do erro da Meta. `ambiguo`: a resposta não chegou (rede ou tempo), então não dá para saber se ela fez o que pedimos. */
function motivoDoErro(status: number, corpo: unknown): string {
  const erro = (typeof corpo === "object" && corpo !== null ? (corpo as { error?: Record<string, unknown> }).error : undefined) ?? {};
  const codigo = typeof erro.code === "number" || typeof erro.code === "string" ? String(erro.code) : null;
  const sub = typeof erro.error_subcode === "number" || typeof erro.error_subcode === "string" ? String(erro.error_subcode) : null;
  const etiqueta = codigo === null ? `HTTP ${status}` : sub === null ? `código ${codigo}` : `código ${codigo}/${sub}`;
  if (codigo === "190") return `O token da conta venceu ou foi revogado (${etiqueta}). Envie os tokens de novo com ig_enviar_token_ao_webhook.`;
  if (codigo === "4" || codigo === "17" || codigo === "32" || codigo === "613") return `A Meta limitou as chamadas desta conta (${etiqueta}).`;
  const traduzida = sub === null ? null : traduzirStatusDoContainer("ERROR", `${sub}`);
  if (traduzida !== null && /: /.test(traduzida)) return `${traduzida.replace(/\.$/, "")} (${etiqueta}).`;
  const mensagem = typeof erro.error_user_msg === "string" ? erro.error_user_msg : typeof erro.message === "string" ? erro.message : "";
  return `A Meta recusou (${etiqueta})${mensagem ? `: ${mensagem.slice(0, 200)}` : ""}.`;
}

async function pedirAGraph(env: Env, token: string, metodo: "GET" | "POST", conta: string, caminho: string, dados: Record<string, unknown> = {}): Promise<RespostaDaGraph> {
  const v = versaoDaGraph(env);
  const base = token.startsWith("IGAA") ? "https://graph.instagram.com" : "https://graph.facebook.com";
  const url = new URL(`${base}/${v}/${caminho.startsWith("@") ? `${encodeURIComponent(conta)}/${caminho.slice(1)}` : encodeURIComponent(caminho)}`);
  const init: RequestInit = { method: metodo, headers: { authorization: `Bearer ${token}`, accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(TEMPO_DO_PEDIDO_MS) };
  if (metodo === "GET") for (const [k, valor] of Object.entries(dados)) url.searchParams.set(k, String(valor));
  else {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = JSON.stringify(dados);
  }
  try {
    const r = await (env.FETCH_GRAPH ?? fetch)(url.toString(), init);
    let corpo: unknown = null;
    try {
      corpo = await r.json();
    } catch {
      // resposta sem JSON
    }
    if (!r.ok || (typeof corpo === "object" && corpo !== null && "error" in corpo)) return { ok: false, motivo: motivoDoErro(r.status, corpo), ambiguo: false };
    return { ok: true, dados: (typeof corpo === "object" && corpo !== null ? corpo : {}) as Record<string, unknown> };
  } catch (e) {
    const tempo = e instanceof Error && e.name === "TimeoutError";
    console.log(`publicador: pedido à Graph falhou antes da resposta: ${e instanceof Error ? `${e.name}: ${e.message.split("?")[0]}` : String(e).split("?")[0]}`.slice(0, 300));
    return { ok: false, motivo: tempo ? "A Meta não respondeu a tempo." : "Não consegui falar com a Meta.", ambiguo: true };
  }
}

const idDe = (r: RespostaDaGraph): string | null => (r.ok && typeof r.dados.id === "string" && r.dados.id !== "" ? r.dados.id : null);

// ---- o Durable Object, pelo ponto de vista do publicador ----

async function noObjeto<T>(fila: PecaDaFila, caminho: string, agora: number, corpo?: unknown): Promise<T> {
  const r = await fila.fetch(`https://fila/motor/agendamentos${caminho}`, { method: corpo === undefined ? "GET" : "POST", headers: { "x-agora": String(agora) }, ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }) });
  return (await r.json()) as T;
}

export interface ResumoDaRodada {
  pegos: number;
  publicados: number;
  falharam: number;
  esperando: number;
}

type Passo = "publicado" | "falhou" | "esperando" | "tentar_de_novo" | "abandonado";

/** Uma rodada: pega os agendados que já podem andar e leva cada um um passo adiante. Nunca lança. */
export async function rodarAgendamentos(env: Env, fila: PecaDaFila): Promise<ResumoDaRodada> {
  const resumo: ResumoDaRodada = { pegos: 0, publicados: 0, falharam: 0, esperando: 0 };
  try {
    const { agendamentos } = await noObjeto<{ agendamentos: Agendamento[] }>(fila, "/pegar", agoraDe(env), { maximo: AGENDADOS_POR_RODADA });
    resumo.pegos = agendamentos.length;
    for (const a of agendamentos) {
      try {
        const passo = await processar(env, fila, a);
        if (passo === "publicado") resumo.publicados++;
        else if (passo === "falhou") resumo.falharam++;
        else if (passo === "esperando") resumo.esperando++;
      } catch (e) {
        // Um erro inesperado num agendado não para os outros: ele conta como tentativa que falhou.
        console.log(`agendamento: erro inesperado (${e instanceof Error ? e.name : "erro"})`);
        await falharTentativa(fila, env, a, "Erro inesperado no Worker.");
        resumo.falharam++;
      }
    }
  } catch (e) {
    console.log(`agendamento: falha ao pegar os agendados (${e instanceof Error ? e.name : "erro"})`);
  }
  if (resumo.pegos > 0) console.log(`agendamento: ${resumo.pegos} pego(s), ${resumo.publicados} publicado(s), ${resumo.falharam} falhou(aram), ${resumo.esperando} esperando a Meta`);
  return resumo;
}

const mudar = (fila: PecaDaFila, env: Env, id: string, mudancas: Mudancas): Promise<{ agendamento: Agendamento | null }> => noObjeto(fila, "/atualizar", agoraDe(env), { id, mudancas });

async function falharDeVez(fila: PecaDaFila, env: Env, a: Agendamento, motivo: string): Promise<Passo> {
  await mudar(fila, env, a.id, { estado: "falhou", fase: null, containers: {}, motivo, trava_ate: null, inicio_da_tentativa: null });
  return "falhou";
}

/** Uma tentativa falhou: tenta de novo em 5 minutos, até a terceira; depois marca "falhou" com o motivo. */
async function falharTentativa(fila: PecaDaFila, env: Env, a: Agendamento, motivo: string): Promise<Passo> {
  const tentativas = a.tentativas + 1;
  if (tentativas >= TENTATIVAS_MAXIMAS) {
    await mudar(fila, env, a.id, { estado: "falhou", fase: null, containers: {}, tentativas, motivo: `${motivo} (${TENTATIVAS_MAXIMAS} tentativas)`, trava_ate: null, inicio_da_tentativa: null });
    return "falhou";
  }
  await mudar(fila, env, a.id, { estado: "agendado", fase: null, containers: {}, tentativas, motivo, proxima_em: agoraDe(env) + INTERVALO_ENTRE_TENTATIVAS_MS, trava_ate: null, inicio_da_tentativa: null });
  return "tentar_de_novo";
}

const temVideo = (p: PedidoDePublicacao): boolean => p.itens.some((i) => i.tipo === "VIDEO");

type Estado = "pronto" | "esperando" | { erro: string };

/** Pergunta à Meta como está um container: pronto, ainda processando ou com erro (com a frase). */
async function estadoDoContainer(env: Env, token: string, conta: string, id: string): Promise<Estado> {
  const r = await pedirAGraph(env, token, "GET", conta, id, { fields: "status_code,status" });
  if (!r.ok) return { erro: r.motivo };
  const codigo = typeof r.dados.status_code === "string" ? r.dados.status_code : "IN_PROGRESS";
  if (codigo === "FINISHED" || codigo === "PUBLISHED") return "pronto";
  if (codigo === "ERROR" || codigo === "EXPIRED") return { erro: traduzirStatusDoContainer(codigo, r.dados.status) };
  return "esperando";
}

/** Quantas publicações a conta já tem nas últimas 24 h: o maior entre a cota da Meta e a contagem do Worker. */
async function cotaUsada(env: Env, fila: PecaDaFila, token: string, conta: string): Promise<{ usadas: number; total: number }> {
  const agora = agoraDe(env);
  const { n } = await noObjeto<{ n: number }>(fila, `/publicados24h?conta=${encodeURIComponent(conta)}`, agora);
  const r = await pedirAGraph(env, token, "GET", conta, "@content_publishing_limit", { fields: "config,quota_usage" });
  let daMeta = 0;
  let total = COTA_DE_24H;
  if (r.ok && Array.isArray(r.dados.data)) {
    const linha = r.dados.data[0] as { quota_usage?: unknown; config?: { quota_total?: unknown } } | undefined;
    if (typeof linha?.quota_usage === "number") daMeta = linha.quota_usage;
    if (typeof linha?.config?.quota_total === "number" && linha.config.quota_total > 0) total = linha.config.quota_total;
  }
  return { usadas: Math.max(daMeta, n), total };
}

async function processar(env: Env, fila: PecaDaFila, original: Agendamento): Promise<Passo> {
  let a = original;
  const agora = agoraDe(env);

  // O Worker parou no meio da publicação: não dá para saber se o post saiu, e repetir seria postar duas vezes.
  if (a.fase === "publicando") {
    return falharDeVez(fila, env, a, "O Worker parou na hora de publicar e não dá para saber se o post saiu. Olhe o perfil antes de agendar de novo.");
  }
  // A hora passou há mais de 1 hora: não publica sozinho.
  if (a.fase === null && a.tentativas === 0 && agora - a.quando > ATRASO_MAXIMO_MS) {
    return falharDeVez(fila, env, a, `Passou da hora: era para sair ${horaNoFuso(a.quando, a.fuso)}, mas o Worker só pôde olhar mais de 1 hora depois. Nada foi publicado.`);
  }

  const resolvido = await resolverTokenDaConta(env, fila, a.conta_id);
  if (!resolvido) return falharTentativa(fila, env, a, "O Worker não tem o token desta conta. Envie os tokens com ig_enviar_token_ao_webhook.");
  const token = resolvido.token;
  const conta = a.conta_id;
  const pedido = a.pedido;

  // ---- 1. criar os containers ----
  if (a.fase === null) {
    const { usadas, total } = await cotaUsada(env, fila, token, conta);
    if (usadas >= total) return falharDeVez(fila, env, a, `A conta já fez ${usadas} publicações nas últimas 24 h (o limite é ${total}). Nada foi publicado: reagende para mais tarde.`);

    await mudar(fila, env, a.id, { estado: "processando", inicio_da_tentativa: agoraDe(env) });
    if (pedido.tipo === "carrossel") {
      const filhos: string[] = [];
      for (const [i, item] of pedido.itens.entries()) {
        const id = idDe(await pedirAGraph(env, token, "POST", conta, "@media", filhoDoCarrossel(item)));
        if (id === null) return falharTentativa(fila, env, a, `A Meta não criou o item ${i + 1} do carrossel.`);
        filhos.push(id);
      }
      a = (await mudar(fila, env, a.id, { fase: "filhos", containers: { filhos } })).agendamento ?? { ...a, fase: "filhos", containers: { filhos } };
    } else {
      const r = await pedirAGraph(env, token, "POST", conta, "@media", containerDoPedido(pedido));
      const id = idDe(r);
      if (id === null) return falharTentativa(fila, env, a, r.ok ? "A Meta não devolveu o container." : r.motivo);
      a = (await mudar(fila, env, a.id, { fase: "container", containers: { container: id } })).agendamento ?? { ...a, fase: "container", containers: { container: id } };
    }
    a = { ...a, inicio_da_tentativa: a.inicio_da_tentativa ?? agoraDe(env) };
  }

  // ---- 2. esperar ficar pronto e publicar ----
  const esperar = env.ESPERAR ?? esperarDeVerdade;
  for (let rodada = 0; ; rodada++) {
    if (a.fase === "filhos") {
      const filhos = a.containers.filhos ?? [];
      let pendente = false;
      for (const id of filhos) {
        const e = await estadoDoContainer(env, token, conta, id);
        if (typeof e === "object") return falharTentativa(fila, env, a, e.erro);
        if (e === "esperando") pendente = true;
      }
      if (!pendente) {
        const r = await pedirAGraph(env, token, "POST", conta, "@media", paiDoCarrossel(pedido, filhos));
        const id = idDe(r);
        if (id === null) return falharTentativa(fila, env, a, r.ok ? "A Meta não devolveu o container do carrossel." : r.motivo);
        a = (await mudar(fila, env, a.id, { fase: "container", containers: { ...a.containers, container: id } })).agendamento ?? { ...a, fase: "container", containers: { ...a.containers, container: id } };
        continue; // o pai também precisa ficar pronto
      }
    } else if (a.fase === "container") {
      const id = a.containers.container!;
      const e = await estadoDoContainer(env, token, conta, id);
      if (typeof e === "object") return falharTentativa(fila, env, a, e.erro);
      if (e === "pronto") return publicar(env, fila, a, token, id);
    }

    // Ainda processando. Passou de 15 minutos desde que esta tentativa começou: desiste desta tentativa.
    if (agoraDe(env) - (a.inicio_da_tentativa ?? agoraDe(env)) > ESPERA_MAXIMA_DO_CONTAINER_MS) {
      return falharTentativa(fila, env, a, "A Meta não terminou de processar a mídia em 15 minutos.");
    }
    // Foto: espera uns segundos aqui mesmo. Vídeo (ou foto demorada): guarda o estado e volta na rodada seguinte.
    if (temVideo(pedido) || rodada >= ESPERAS_NA_RODADA_MS.length) {
      await mudar(fila, env, a.id, { proxima_em: agoraDe(env) + VOLTAR_EM_MS, trava_ate: null });
      return "esperando";
    }
    await esperar(ESPERAS_NA_RODADA_MS[rodada]!);
  }
}

/** O container está pronto: publica. Daqui não há volta; rede que cai agora não vira tentativa nova. */
async function publicar(env: Env, fila: PecaDaFila, a: Agendamento, token: string, container: string): Promise<Passo> {
  const { ok } = await noObjeto<{ ok: boolean }>(fila, "/publicando", agoraDe(env), { id: a.id });
  if (!ok) return "abandonado"; // cancelaram ou mudaram o agendado no meio do caminho
  const r = await pedirAGraph(env, token, "POST", a.conta_id, "@media_publish", { creation_id: container });
  if (!r.ok) {
    if (r.ambiguo) return falharDeVez(fila, env, a, "A rede falhou na hora de publicar e não dá para saber se o post saiu. Olhe o perfil antes de agendar de novo.");
    return falharTentativa(fila, env, a, r.motivo);
  }
  const midia = idDe(r);
  if (midia === null) return falharDeVez(fila, env, a, "A Meta respondeu sem o número da publicação e não dá para saber se o post saiu. Olhe o perfil antes de agendar de novo.");
  let permalink: string | undefined;
  const p = await pedirAGraph(env, token, "GET", a.conta_id, midia, { fields: "permalink" });
  if (p.ok && typeof p.dados.permalink === "string" && p.dados.permalink.startsWith("https://")) permalink = p.dados.permalink;
  const agora = agoraDe(env);
  await mudar(fila, env, a.id, { estado: "publicado", fase: null, containers: {}, midia_id: midia, ...(permalink ? { permalink } : {}), publicado_em: agora, motivo: null, trava_ate: null, inicio_da_tentativa: null });
  return "publicado";
}
