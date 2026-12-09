// Estado do token e da conta (ig_estado_do_token e `npm run doctor`). Nunca devolve o token.

import { CONTA_TOKEN, mensagemSemToken } from "./cofre.ts";
import type { Contexto } from "./contexto.ts";
import { ErroGraph } from "./erros.ts";
import { TokenAusente } from "./graph.ts";
import type { Politica } from "./perfis.ts";
import { lerEstadoDoWorker } from "./regras.ts";
import { limpar } from "./segredos.ts";
import { avisoDeWorkerAtrasado } from "./versao-do-worker.ts";

export interface EstadoDeToken {
  /** "token 1", "token 2": a posição na lista (o valor nunca aparece). */
  token: string;
  /** O nome do usuário do sistema da Meta (`/me`). */
  usuario: string | null;
  ok: boolean;
  /** Só quando falhou: o motivo. */
  motivo?: string;
  /** As contas do Instagram que ele alcança. */
  contas: Array<{ id: string; username: string | null }>;
  permissoes: { concedidas: string[] } | { erro: string } | null;
}

export interface EstadoDoToken {
  /** true quando o token está cadastrado, a conta conferiu e as permissões foram lidas. */
  saudavel: boolean;
  keychain: { token_cadastrado: boolean };
  /** A primeira conta da lista. */
  conta: { id: string; username: string } | { erro: string } | null;
  /** As permissões do primeiro token. */
  permissoes: { concedidas: string[] } | { erro: string } | null;
  /** 0.10.0: um bloco por token (sem o valor): o usuário do sistema, as contas que ele alcança e as permissões. */
  tokens: EstadoDeToken[];
  graph_versao: string;
  perfil: string;
  grupos_so_leitura: string[];
  problemas: string[];
  /** Conta que aparece em mais de um token: normal numa agência, por isso não derruba `saudavel`. */
  avisos: string[];
  /** 0.8.1: só na cópia da extensão: o token do campo está no cofre do computador, onde a aba Code o procura? */
  keychain_sincronizado?: boolean;
  /** Só quando a sincronia falhou: a aba Code pode não achar o token. */
  aviso_keychain?: string;
  /** 0.11.1: só com o webhook com fila configurado e respondendo: a versão do Worker (null nos Workers de antes da 0.11.1) e, se está atrasado, o aviso. */
  worker?: { versao: string | null; aviso?: string };
}

function texto(erro: unknown): string {
  return limpar(erro instanceof ErroGraph || erro instanceof Error ? erro.message : String(erro));
}

/** A versão do Worker, se o webhook com fila está ligado e respondeu. Nunca derruba a checagem do token. */
async function versaoDoWorker(ctx: ContextoDoEstado, signal?: AbortSignal): Promise<EstadoDoToken["worker"]> {
  try {
    if (!ctx.webhook) return undefined;
    const web = await ctx.webhook.resolver();
    if (web.estado !== "ok") return undefined;
    const lido = await lerEstadoDoWorker(web, { ...(ctx.webhook.fetch ? { fetch: ctx.webhook.fetch } : {}), ...(ctx.agora ? { agora: ctx.agora } : {}), ...(signal ? { signal } : {}) });
    const aviso = avisoDeWorkerAtrasado(lido.versao);
    return { versao: typeof lido.versao === "string" ? lido.versao : null, ...(aviso ? { aviso } : {}) };
  } catch {
    return undefined;
  }
}

/** Só o que a checagem usa do Contexto (o doctor monta isto sem criar o resto). */
export type ContextoDoEstado = Pick<Contexto, "config" | "graph" | "cofre" | "conta" | "contas"> & Partial<Pick<Contexto, "sincronia" | "webhook" | "agora">>;

export async function verificarEstado(ctx: ContextoDoEstado, politica: Politica, signal?: AbortSignal): Promise<EstadoDoToken> {
  const opcoes = signal ? { signal } : {};
  const problemas: string[] = [];
  const avisos: string[] = [];
  let tokenCadastrado = false;
  try {
    tokenCadastrado = (await ctx.cofre.ler(CONTA_TOKEN)) !== null;
  } catch (erro) {
    problemas.push(`Keychain: ${texto(erro)}`);
  }
  let conta: EstadoDoToken["conta"] = null;
  let permissoes: EstadoDoToken["permissoes"] = null;
  const tokens: EstadoDeToken[] = [];
  if (!tokenCadastrado) {
    problemas.push(mensagemSemToken());
  } else {
    // atualizar: a conta que a Meta parou de devolver aparece na hora (no máximo uma descoberta nova a cada 30 s), não só na próxima partida.
    await ctx.contas.atualizar();
    for (const t of ctx.contas.tokens) {
      const nome = `token ${t.posicao}`;
      const doToken: EstadoDeToken = { token: nome, usuario: t.usuario, ok: t.ok, ...(t.motivo ? { motivo: t.motivo } : {}), contas: [], permissoes: null };
      tokens.push(doToken);
      if (!t.ok) {
        problemas.push(`${nome}${t.usuario ? ` (${t.usuario})` : ""}: ${t.motivo ?? "falhou"}`);
        continue;
      }
      // As contas que o token alcança (inclusive a que valeu no token anterior, quando aparece em dois).
      for (const c of t.contas.flatMap((id) => ctx.contas.contas.find((x) => x.id === id) ?? [])) {
        if (ctx.contas.sintetico) {
          // Sem descoberta (uma conta só, vinda da configuração): confere o ID com a Meta, como sempre.
          try {
            const r = await c.graph.get<{ id?: string; username?: string }>(c.id, { fields: "id,username" }, opcoes);
            if (r.id !== c.id || !r.username) {
              if (conta === null) conta = { erro: `A Meta devolveu o ID ${r.id ?? "(vazio)"} para IG_ACCOUNT_ID=${c.id}.` };
              problemas.push("A conta devolvida pela Meta não é a configurada.");
            } else {
              if (conta === null) conta = { id: r.id, username: r.username };
              doToken.contas.push({ id: r.id, username: r.username });
              c.conta.arroba = r.username;
            }
          } catch (erro) {
            if (!(erro instanceof TokenAusente) && conta === null) conta = { erro: texto(erro) };
            problemas.push(`Conta: ${texto(erro)}`);
          }
        } else {
          doToken.contas.push({ id: c.id, username: c.conta.arroba });
          if (conta === null) conta = c.conta.arroba ? { id: c.id, username: c.conta.arroba } : { erro: "A Meta não devolveu o @ desta conta." };
        }
      }
      try {
        const corpo = await t.graph.get<{ data?: Array<{ permission?: string; status?: string }> }>("me/permissions", {}, opcoes);
        const concedidas = (corpo.data ?? [])
          .filter((p) => p.status === "granted" && typeof p.permission === "string")
          .map((p) => p.permission as string)
          .sort();
        doToken.permissoes = { concedidas };
      } catch (erro) {
        doToken.permissoes = { erro: texto(erro) };
        problemas.push(`Permissões${ctx.contas.tokens.length > 1 ? ` (${nome})` : ""}: ${texto(erro)}`);
      }
      if (permissoes === null) permissoes = doToken.permissoes;
    }
    // 0.10.1: token que funciona mas não alcança conta nenhuma, e conta que já esteve conectada e saiu: problema, nunca "saudável".
    problemas.push(...ctx.contas.problemasDeConta());
    for (const r of ctx.contas.repetidas) avisos.push(`A conta ${r.arroba ? `@${r.arroba}` : r.id} aparece nos tokens ${r.token_mantido} e ${r.token_ignorado}: vale o token ${r.token_mantido}.`);
  }
  const sincronia = (await ctx.sincronia) ?? null;
  const worker = await versaoDoWorker(ctx, signal);
  return {
    ...(worker ? { worker } : {}),
    ...(sincronia ? { keychain_sincronizado: sincronia.keychain_sincronizado, ...(sincronia.aviso ? { aviso_keychain: sincronia.aviso } : {}) } : {}),
    saudavel: problemas.length === 0,
    keychain: { token_cadastrado: tokenCadastrado },
    conta,
    permissoes,
    tokens,
    graph_versao: ctx.config.graphVersao,
    perfil: politica.perfil,
    grupos_so_leitura: [...politica.soLeitura].sort(),
    problemas,
    avisos,
  };
}
