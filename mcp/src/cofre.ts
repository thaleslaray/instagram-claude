// De onde vem cada segredo (spec 5.1), em ordem:
// 1. Os campos seguros do Claude Desktop (`.mcpb`, `"sensitive": true`): o Desktop guarda o valor
//    no cofre do sistema (Mac ou Windows) e entrega ao servidor como IG_TOKEN. Decisão do autor em 10/11/2026: o .mcpb é o caminho principal.
// 2. O cofre do computador, onde a cópia da extensão grava o token na partida (0.8.1) para a cópia da aba Code achar:
//    no Mac o Keychain (serviço `instagram-mcp`; `guardar-token` também grava lá, só Mac); no Windows o arquivo
//    `%APPDATA%\instagram-mcp\token.dpapi`, cifrado com a DPAPI do Windows (cofre-windows.ts).
// Nada de .env nem parâmetro de ferramenta. `IG_TESTE_TOKEN` só vale com a Graph falsa em 127.0.0.1.

import { ehBaseLocal, ehExtensao, ehPlugin, ErroConfig, lerCampo, type Config } from "./config.ts";
import { log as logar } from "./log.ts";
import { registrar } from "./segredos.ts";
import { CofreWindows } from "./cofre-windows.ts";
import { executarReal, type Executor } from "./sistema.ts";

export const SERVICO_KEYCHAIN = "instagram-mcp";
export const CONTA_TOKEN = "token-suat";
/** 0.10.0: os tokens que a página de contas adicionou (item separado, lista por vírgula). A sincronia do campo da extensão nunca mexe nele. */
export const CONTA_TOKENS_EXTRAS = "tokens-extras";

export interface Cofre {
  /** Devolve o valor guardado para a conta, ou null quando ainda não foi cadastrado. */
  ler(conta: string): Promise<string | null>;
}

export const MENSAGEM_SEM_TOKEN =
  "Token não cadastrado: cole o token no campo da extensão Instagram no Claude Desktop e reinicie o Claude Desktop. Sem a extensão (só no Mac): rode `npm run guardar-token` no terminal.";
export const MENSAGEM_SEM_TOKEN_NA_EXTENSAO = "Token não cadastrado: abra as configurações da extensão Instagram no Claude Desktop e cole o token no campo dele.";

export const MENSAGEM_SEM_TOKEN_NO_PLUGIN =
  "Token não cadastrado: peça ao Claude para abrir a página de contas (diga \"quero adicionar uma conta do Instagram\") e cole o token lá, ou cole o token no campo da extensão Instagram no Claude Desktop e reinicie o Claude Desktop. O token não vai nas opções do plugin: fica no cofre do computador.";

/** A frase de "sem token" que serve à instalação (extensão, plugin ou terminal). */
export const mensagemSemToken = (): string => (ehExtensao() ? MENSAGEM_SEM_TOKEN_NA_EXTENSAO : ehPlugin() ? MENSAGEM_SEM_TOKEN_NO_PLUGIN : MENSAGEM_SEM_TOKEN);

/**
 * 0.10.0: o item do cofre (Keychain, DPAPI) e o campo da extensão guardam a LISTA de tokens, um por portfólio da Meta. Quem lê separa por
 * vírgula, espaço ou linha. Um token só é uma lista de um (igual ao de antes). Ao gravar, o separador é a vírgula: o comando
 * `security -i` não aceita quebra de linha dentro do valor.
 */
export const SEPARADOR_DE_TOKENS = ",";

export interface ListaDeTokens {
  tokens: string[];
  /** O que foi descartado ou juntado, em português e SEM nenhum valor de token. */
  avisos: string[];
}

/**
 * Separa e confere uma lista de tokens (vírgula, ponto e vírgula, espaço ou linha). Tira os repetidos. Com `exigirEAA`, quem não começa
 * com EAA é descartado (com aviso, sem mostrar o valor). Todo token que fica é registrado para a limpeza de segredos.
 */
export function separarTokens(texto: string, opcoes: { exigirEAA?: boolean } = {}): ListaDeTokens {
  const exigirEAA = opcoes.exigirEAA ?? false;
  const tokens: string[] = [];
  const avisos: string[] = [];
  let invalidos = 0;
  let repetidos = 0;
  for (const item of texto.split(/[\s,;]+/)) {
    if (item === "") continue;
    if (exigirEAA && !item.startsWith("EAA")) {
      invalidos++;
      continue;
    }
    if (tokens.includes(item)) {
      repetidos++;
      continue;
    }
    tokens.push(item);
    registrar(item);
  }
  if (invalidos > 0) avisos.push(`${invalidos === 1 ? "1 item do campo" : `${invalidos} itens do campo`} não ${invalidos === 1 ? "parece" : "parecem"} ${invalidos === 1 ? "um token" : "tokens"} da Meta (todo token começa com EAA) e ${invalidos === 1 ? "foi ignorado" : "foram ignorados"}.`);
  if (repetidos > 0) avisos.push(`${repetidos === 1 ? "1 token estava repetido" : `${repetidos} tokens estavam repetidos`} no campo e ${repetidos === 1 ? "foi contado" : "foram contados"} uma vez só.`);
  return { tokens, avisos };
}

/** Os tokens guardados no cofre, na ordem. Vazio quando ainda não foi cadastrado nenhum. */
export async function lerTokensDoCofre(cofre: Cofre): Promise<string[]> {
  return separarTokens((await cofre.ler(CONTA_TOKEN)) ?? "").tokens;
}

/** Nomes de conta e de serviço do Keychain: letras minúsculas, números, hífen. Nada que vire opção do `security`. */
const NOME_SEGURO = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function conferirNomeKeychain(nome: string): string {
  if (!NOME_SEGURO.test(nome)) throw new Error(`Nome inválido para o Keychain: ${nome}`);
  return nome;
}

/** Cofre em memória: usado pelos testes e pelo autoteste. */
export class CofreEmMemoria implements Cofre {
  #token: string | null;
  #outros: Record<string, string>;
  constructor(token: string | null, outros: Record<string, string> = {}) {
    this.#token = token;
    this.#outros = outros;
    registrar(token);
    for (const valor of Object.values(outros)) registrar(valor);
  }
  async ler(conta: string): Promise<string | null> {
    if (conta === CONTA_TOKEN) return this.#token;
    return this.#outros[conta] ?? null;
  }
}

export interface OpcoesKeychain {
  /** Troca o `execFile` (testes). */
  executar?: Executor;
  /** Serviço do Keychain. Só os testes trocam. */
  servico?: string;
}

/** `security find-generic-password` do macOS. Sem shell; o valor só existe em memória. */
export class CofreKeychain implements Cofre {
  #executar: Executor;
  #servico: string;
  constructor(opcoes: OpcoesKeychain = {}) {
    this.#executar = opcoes.executar ?? executarReal;
    this.#servico = conferirNomeKeychain(opcoes.servico ?? SERVICO_KEYCHAIN);
  }

  async ler(conta: string): Promise<string | null> {
    conferirNomeKeychain(conta);
    const resultado = await this.#executar("security", ["find-generic-password", "-s", this.#servico, "-a", conta, "-w"]);
    // 44 = item ausente (errSecItemNotFound): não é falha, é "ainda não cadastrado".
    if (resultado.codigo === 44) return null;
    if (resultado.codigo !== 0) {
      // A saída do `security` fica de fora da mensagem de propósito.
      throw new Error(`Não consegui ler o Keychain (security saiu com código ${resultado.codigo}). Confira se o Mac está desbloqueado.`);
    }
    const valor = resultado.stdout.replace(/\r?\n$/, "");
    if (valor === "") return null;
    registrar(valor);
    return valor;
  }
}

type Ambiente = Record<string, string | undefined>;

/** Valor de um campo do Desktop: vazio, só espaços ou o marcador não substituído (`${user_config.X}`) contam como ausentes. */
function campoDoDesktop(env: Ambiente, nome: string): string | null {
  return lerCampo(env, nome) || null;
}

/**
 * O token (ou os tokens, 0.10.0) vindo do campo seguro do `.mcpb`. Sem ele, devolve null e o Keychain decide.
 * Cada token precisa começar com EAA: o que não começa é descartado com um aviso no log (sem o valor); se nenhum serve, a partida falha.
 */
export function cofreDosCamposDoDesktop(env: Ambiente): CofreEmMemoria | null {
  const campo = campoDoDesktop(env, "IG_TOKEN");
  if (campo === null) return null;
  const { tokens, avisos } = separarTokens(campo, { exigirEAA: true });
  if (tokens.length === 0) {
    throw new ErroConfig(
      "O campo \"Token do Instagram\" não parece um token da Meta (todo token começa com EAA). " +
        "Gere de novo no painel da Meta e cole no campo da extensão, em Configurações > Extensões.",
    );
  }
  for (const aviso of avisos) logar(`[instagram-mcp] ${aviso}`);
  return new CofreEmMemoria(tokens.join(SEPARADOR_DE_TOKENS));
}

/**
 * Escolhe o cofre na partida.
 * `IG_TESTE_TOKEN` e `IG_KEYCHAIN_SERVICO` existem só para os testes e o autoteste: são aceitos
 * SÓ quando `IG_GRAPH_BASE` aponta para 127.0.0.1 (a Graph falsa). Fora disso a partida falha,
 * para nunca mandar um token de variável de ambiente para a Meta.
 */
export function escolherCofre(config: Config, env: Ambiente = process.env, executar?: Executor, plataforma: string = process.platform): Cofre {
  const doDesktop = cofreDosCamposDoDesktop(env);
  if (doDesktop) return doDesktop;
  const tokenTeste = env.IG_TESTE_TOKEN;
  if (tokenTeste !== undefined && tokenTeste !== "") {
    if (!ehBaseLocal(config.graphBase)) {
      throw new ErroConfig(
        "IG_TESTE_TOKEN só vale nos testes, com IG_GRAPH_BASE apontando para http://127.0.0.1. " +
          "Tire essa variável da configuração: o token de verdade fica no campo da extensão e no cofre do computador.",
      );
    }
    return new CofreEmMemoria(separarTokens(tokenTeste).tokens.join(SEPARADOR_DE_TOKENS) || tokenTeste);
  }
  const servico = env.IG_KEYCHAIN_SERVICO;
  if (servico !== undefined && servico !== "") {
    if (!ehBaseLocal(config.graphBase)) {
      throw new ErroConfig(
        "IG_KEYCHAIN_SERVICO só vale nos testes, com IG_GRAPH_BASE apontando para http://127.0.0.1. Tire essa variável da configuração.",
      );
    }
    if (!NOME_SEGURO.test(servico)) throw new ErroConfig(`IG_KEYCHAIN_SERVICO inválido (${servico}).`);
    return new CofreKeychain({ servico, ...(executar ? { executar } : {}) });
  }
  if (plataforma === "win32") return new CofreWindows(executar ? { executar } : {});
  return new CofreKeychain(executar ? { executar } : {});
}
