// 0.8.1: a cópia da extensão (a que recebe o token do campo "Token do Instagram") deixa o token e o IG ID onde a cópia
// da aba Code os acha, para quem instala só a extensão não precisar de `npm run guardar-token` nem de IG_ACCOUNT_ID no comando.
// - Token: Keychain no Mac (serviço `instagram-mcp`, conta `token-suat`, o mesmo lugar do guardar-token); no Windows o
//   arquivo DPAPI (cofre-windows.ts). Só grava se estiver ausente ou diferente. O valor nunca é impresso nem devolvido.
// - IG ID: configuracao.json na pasta de dados do usuário (permissão 600). A cópia da aba Code o usa quando o ambiente
//   não traz IG_ACCOUNT_ID; o do ambiente vence.
// Tudo por executor injetável. Não roda com a Graph falsa (127.0.0.1) nem em outro sistema que não Mac e Windows.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gravarNoKeychain } from "./cadastro.ts";
import { CofreKeychain, CONTA_TOKEN, SEPARADOR_DE_TOKENS, separarTokens, type Cofre } from "./cofre.ts";
import { CofreWindows, gravarNoCofreDoWindows } from "./cofre-windows.ts";
import { ehBaseLocal, ehExtensao, lerCampo, pastaDeDados, type Config } from "./config.ts";
import { log as logar } from "./log.ts";
import { limpar } from "./segredos.ts";
import type { Executor } from "./sistema.ts";

export const CAMINHO_CONFIGURACAO_PADRAO = join(pastaDeDados(), "configuracao.json");

export interface ResultadoSincronia {
  /** O token do campo está no cofre do computador (já estava igual, ou foi gravado agora). */
  keychain_sincronizado: boolean;
  /** Só quando falhou algo: o que o dono precisa saber (sem nenhum valor secreto). */
  aviso?: string;
}

export const AVISO_SEM_SINCRONIA =
  "Não consegui guardar o token no cofre do computador: a aba Code pode não achar o token. Reinicie o Claude Desktop para tentar de novo.";
export const AVISO_SEM_ID =
  "Não consegui guardar o IG ID da conta: a aba Code pode pedir o IG_ACCOUNT_ID no comando que liga a cópia dela.";

/** O conteúdo de configuracao.json como objeto solto (arquivo ausente, ilegível ou que não é objeto: vazio). */
function lerArquivoDeConfiguracao(caminho: string): Record<string, unknown> {
  try {
    const dados: unknown = JSON.parse(readFileSync(caminho, "utf8"));
    return typeof dados === "object" && dados !== null && !Array.isArray(dados) ? (dados as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Grava configuracao.json (pasta 700, arquivo 600, troca atômica). */
function gravarArquivoDeConfiguracao(caminho: string, dados: Record<string, unknown>): void {
  mkdirSync(dirname(caminho), { recursive: true, mode: 0o700 });
  const temporario = `${caminho}.${process.pid}.tmp`;
  writeFileSync(temporario, `${JSON.stringify(dados, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporario, caminho);
  try {
    chmodSync(caminho, 0o600);
  } catch {
    // No Windows o chmod quase não faz nada; a pasta já é do usuário (%APPDATA%).
  }
}

/** O IG ID guardado pela extensão, ou null (arquivo ausente, ilegível ou com ID inválido). */
export function lerContaSalva(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): string | null {
  const id = lerArquivoDeConfiguracao(caminho).conta_id;
  return typeof id === "string" && /^\d+$/.test(id) ? id : null;
}

/** Grava o IG ID em configuracao.json, sem mexer nos outros campos do arquivo. Só grava se mudou. */
export function gravarContaSalva(contaId: string, caminho: string = CAMINHO_CONFIGURACAO_PADRAO): void {
  if (lerContaSalva(caminho) === contaId) return;
  gravarArquivoDeConfiguracao(caminho, { ...lerArquivoDeConfiguracao(caminho), conta_id: contaId });
}

export interface ContaSalva {
  id: string;
  arroba: string | null;
  /** 0.10.1: o identificador curto (um resumo, nunca o valor) do token de onde a conta veio: diz de qual token ela saiu, se sumir. */
  ref?: string;
}

function lerListaDeContas(lista: unknown): ContaSalva[] {
  if (!Array.isArray(lista)) return [];
  return lista.flatMap((c): ContaSalva[] => {
    const o = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
    return typeof o.id === "string" && /^\d+$/.test(o.id) ? [{ id: o.id, arroba: typeof o.arroba === "string" && o.arroba !== "" ? o.arroba : null, ...(typeof o.ref === "string" && o.ref !== "" ? { ref: o.ref } : {}) }] : [];
  });
}

const paraGravar = (contas: readonly ContaSalva[]) => contas.map((c) => ({ id: c.id, arroba: c.arroba, ...(c.ref ? { ref: c.ref } : {}) }));

/** 0.10.0: as contas que a última descoberta achou (só para mostrar algo se a Meta estiver fora na partida; a verdade é a descoberta). */
export function lerContasSalvas(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): ContaSalva[] {
  return lerListaDeContas(lerArquivoDeConfiguracao(caminho).contas);
}

/** 0.10.1: as contas que o token deixou de devolver e que ainda não voltaram (`contas_que_sairam`): a lista anterior não se perde ao regravar `contas`. */
export function lerContasQueSairam(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): ContaSalva[] {
  return lerListaDeContas(lerArquivoDeConfiguracao(caminho).contas_que_sairam);
}

/**
 * 0.10.0: grava `contas: [{id, arroba}]` em configuracao.json, sem mexer no resto. Só grava se mudou.
 * 0.10.1: `queSairam` (as que o token não devolve mais) vai em `contas_que_sairam`, para a próxima partida ainda saber delas.
 */
export function gravarContasSalvas(contas: readonly ContaSalva[], caminho: string = CAMINHO_CONFIGURACAO_PADRAO, queSairam: readonly ContaSalva[] = []): void {
  const novas = paraGravar(contas);
  const sairam = paraGravar(queSairam);
  if (JSON.stringify(lerContasSalvas(caminho)) === JSON.stringify(novas) && JSON.stringify(lerContasQueSairam(caminho)) === JSON.stringify(sairam)) return;
  const dados: Record<string, unknown> = { ...lerArquivoDeConfiguracao(caminho), contas: novas };
  if (sairam.length > 0) dados.contas_que_sairam = sairam;
  else delete dados.contas_que_sairam;
  gravarArquivoDeConfiguracao(caminho, dados);
}

/** 0.10.0: o número `contas_versao` de configuracao.json (0 se não existir). Sobe a cada vez que a página de contas adiciona ou remove um token. */
export function lerContasVersao(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): number {
  const n = lerArquivoDeConfiguracao(caminho).contas_versao;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0;
}

/** 0.10.0: sobe `contas_versao` em 1, sem mexer no resto do arquivo. As outras cópias leem esse número e refazem a descoberta. Devolve o novo. */
export function subirContasVersao(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): number {
  const novo = lerContasVersao(caminho) + 1;
  gravarArquivoDeConfiguracao(caminho, { ...lerArquivoDeConfiguracao(caminho), contas_versao: novo });
  return novo;
}

/** 0.10.0: os nomes de cliente dados pela página (`ref` do token -> nome). O nome não é segredo; o token nunca vai aqui. */
export function lerClientes(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): Record<string, string> {
  const o = lerArquivoDeConfiguracao(caminho).clientes;
  if (typeof o !== "object" || o === null || Array.isArray(o)) return {};
  return Object.fromEntries(Object.entries(o as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""));
}

/** 0.10.0: dá (ou, com null, tira) o nome de cliente de um token, sem mexer no resto do arquivo. Devolve o mapa novo. */
export function gravarCliente(ref: string, nome: string | null, caminho: string = CAMINHO_CONFIGURACAO_PADRAO): Record<string, string> {
  const clientes = { ...lerClientes(caminho) };
  if (nome === null || nome === "") delete clientes[ref];
  else clientes[ref] = nome;
  gravarArquivoDeConfiguracao(caminho, { ...lerArquivoDeConfiguracao(caminho), clientes });
  return clientes;
}

/** 0.11.0: o endereço do webhook com fila que a extensão guardou (o token fica no cofre, nunca aqui), ou null. */
export function lerWebhookUrlSalva(caminho: string = CAMINHO_CONFIGURACAO_PADRAO): string | null {
  const url = lerArquivoDeConfiguracao(caminho).webhook_url;
  return typeof url === "string" && url !== "" ? url : null;
}

/** 0.11.0: grava (ou, com null, tira) o endereço do webhook em configuracao.json, sem mexer no resto. Só grava se mudou. */
export function gravarWebhookUrlSalva(url: string | null, caminho: string = CAMINHO_CONFIGURACAO_PADRAO): void {
  if (lerWebhookUrlSalva(caminho) === url) return;
  const dados = { ...lerArquivoDeConfiguracao(caminho) };
  if (url === null) delete dados.webhook_url;
  else dados.webhook_url = url;
  gravarArquivoDeConfiguracao(caminho, dados);
}

export interface DependenciasSincronia {
  executar: Executor;
  /** Padrão: o sistema em que o processo roda. */
  plataforma?: string;
  /** O ambiente do processo (o stdio passa o do processo). */
  env: Record<string, string | undefined>;
  /** Padrão: configuracao.json na pasta de dados. */
  caminhoConfiguracao?: string;
  /** Troca o arquivo do token no Windows (só os testes). */
  caminhoTokenWindows?: string;
  /** Padrão: log do servidor (stderr). */
  log?: (linha: string) => void;
}

/**
 * Roda na partida da cópia da extensão. Devolve null quando não se aplica (não é a extensão, sem token no campo, Graph falsa,
 * sistema sem cofre). Nunca lança: falha vira `keychain_sincronizado: false` e uma linha no stderr, sem o valor.
 */
export async function sincronizarComACodeTab(config: Config, deps: DependenciasSincronia): Promise<ResultadoSincronia | null> {
  const env = deps.env;
  const plataforma = deps.plataforma ?? process.platform;
  const dizer = deps.log ?? logar;
  if (!ehExtensao(env) || ehBaseLocal(config.graphBase)) return null;
  if (plataforma !== "darwin" && plataforma !== "win32") return null;
  // 0.10.0: o campo pode ter vários tokens. O cofre guarda a lista (vírgula), só com os que começam com EAA.
  const lista = separarTokens(lerCampo(env, "IG_TOKEN"), { exigirEAA: true }).tokens;
  if (lista.length === 0) return null;
  const token = lista.join(SEPARADOR_DE_TOKENS);

  let resultado: ResultadoSincronia;
  try {
    const cofre: Cofre =
      plataforma === "darwin"
        ? new CofreKeychain({ executar: deps.executar })
        : new CofreWindows({ executar: deps.executar, ...(deps.caminhoTokenWindows ? { caminho: deps.caminhoTokenWindows } : {}) });
    let atual: string | null = null;
    try {
      atual = await cofre.ler(CONTA_TOKEN);
    } catch {
      // Não deu para ler: tenta gravar; a gravação confere sozinha.
    }
    if (atual === null || separarTokens(atual).tokens.join(SEPARADOR_DE_TOKENS) !== token) {
      if (plataforma === "darwin") await gravarNoKeychain(CONTA_TOKEN, token, { executar: deps.executar });
      else await gravarNoCofreDoWindows(token, { executar: deps.executar, ...(deps.caminhoTokenWindows ? { caminho: deps.caminhoTokenWindows } : {}) });
    }
    resultado = { keychain_sincronizado: true };
  } catch (erro) {
    dizer(`[instagram-mcp] ${limpar(`não consegui guardar o token no cofre do computador: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
    resultado = { keychain_sincronizado: false, aviso: AVISO_SEM_SINCRONIA };
  }

  try {
    // 0.10.0: sem IG_ACCOUNT_ID não há "conta preferida" para guardar (as contas vêm da descoberta).
    if (config.contaId !== "") gravarContaSalva(config.contaId, deps.caminhoConfiguracao);
  } catch (erro) {
    dizer(`[instagram-mcp] não consegui guardar o IG ID da conta: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
    resultado = { ...resultado, aviso: [resultado.aviso, AVISO_SEM_ID].filter(Boolean).join(" ") };
  }
  return resultado;
}
