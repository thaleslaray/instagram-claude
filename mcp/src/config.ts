// Configuração do servidor, lida das variáveis de ambiente.
// Nenhum segredo mora aqui: o token vem do Cofre (cofre.ts).

import { homedir } from "node:os";
import { join } from "node:path";

export const BASE_PADRAO = "https://graph.facebook.com";
export const VERSAO_PADRAO = "v27.0";

export interface Config {
  /**
   * 0.10.0: o IG ID da conta que aparece primeiro (`IG_ACCOUNT_ID` ou o `conta_id` que a extensão guardou), ou "" quando não há
   * preferência. As contas de verdade vêm da descoberta na partida (contas.ts); com SUAT, `/me` é o usuário do sistema, nunca a conta.
   */
  contaId: string;
  /** Versão da Graph usada em todo caminho, por exemplo `v27.0`. */
  graphVersao: string;
  /** Host da Graph, sem barra no fim. Só os testes trocam. */
  graphBase: string;
}

export class ErroConfig extends Error {
  override name = "ErroConfig";
}

type Ambiente = Record<string, string | undefined>;

/** Diz se a base aponta para a máquina local (127.0.0.1), o único destino aceito além da Meta. */
export function ehBaseLocal(base: string): boolean {
  try {
    const url = new URL(base);
    return url.protocol === "http:" && url.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

function lerBase(valor: string | undefined): string {
  if (valor === undefined || valor.trim() === "") return BASE_PADRAO;
  const base = valor.trim().replace(/\/+$/, "");
  if (base === BASE_PADRAO || ehBaseLocal(base)) return base;
  // Qualquer outro host receberia o token no cabeçalho: recusa.
  throw new ErroConfig(
    `IG_GRAPH_BASE inválido (${base}). Use ${BASE_PADRAO} (padrão) ou, só em testes, http://127.0.0.1:<porta>.`,
  );
}

/**
 * Lê uma variável de ambiente já sem espaços. Campo opcional do `.mcpb` que o usuário deixou em
 * branco pode chegar como o marcador cru (`${user_config.X}`): conta como vazio.
 */
export function lerCampo(env: Record<string, string | undefined>, nome: string): string {
  const valor = env[nome]?.trim() ?? "";
  return valor.startsWith("${") ? "" : valor;
}

/**
 * A pasta de dados do usuário, por sistema: no Mac `~/Library/Application Support/instagram-mcp`, no Windows
 * `%APPDATA%\\instagram-mcp`, nos outros `~/.config/instagram-mcp`. Guarda privados.json, publicacoes.json,
 * autorizacao.json, eventos-cursor.json, contas/<id>/ (publicacoes.json e privados.json de cada conta, 0.10.0), configuracao.json (o IG ID, a lista de contas e o endereço do webhook com fila vindos dos campos da extensão) e, no Windows, token.dpapi, webhook-token.dpapi e webhook-admin-secret.dpapi.
 */
export function pastaDeDados(
  plataforma: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  casa: string = homedir(),
): string {
  if (plataforma === "darwin") return join(casa, "Library", "Application Support", "instagram-mcp");
  if (plataforma === "win32") {
    const appdata = (env.APPDATA ?? "").trim();
    return `${appdata !== "" ? appdata.replace(/[\\/]+$/, "") : `${casa}\\AppData\\Roaming`}\\instagram-mcp`;
  }
  return join(casa, ".config", "instagram-mcp");
}

/**
 * `contaSalva` é o IG ID que a cópia da extensão deixou em configuracao.json: só vale quando o ambiente não traz `IG_ACCOUNT_ID`
 * (o do ambiente sempre vence).
 */
/** O ambiente do processo, para quem não pode ler `process` direto (o stdio). */
export const ambienteDoProcesso = (): Record<string, string | undefined> => process.env;

export function lerConfig(env: Ambiente = process.env, contaSalva: string | null = null): Config {
  // 0.10.0: o IG ID deixou de ser obrigatório (as contas são descobertas pelo token). Preenchido, só põe aquela conta em primeiro.
  const contaId = lerCampo(env, "IG_ACCOUNT_ID") || (contaSalva ?? "");
  if (contaId !== "" && !/^\d+$/.test(contaId)) {
    throw new ErroConfig(`IG_ACCOUNT_ID inválido (${contaId}): deve ter só números, como 17841400000000000.`);
  }

  const graphVersao = lerCampo(env, "IG_GRAPH_VERSION") || VERSAO_PADRAO;
  if (!/^v\d+\.\d+$/.test(graphVersao)) {
    throw new ErroConfig(`IG_GRAPH_VERSION inválido (${graphVersao}): use o formato v27.0.`);
  }

  return { contaId, graphVersao, graphBase: lerBase(env.IG_GRAPH_BASE) };
}

/** 0.10.0: a pasta de uma conta dentro da pasta de dados (`contas/<id>/`): publicacoes.json e privados.json moram aqui. */
export const pastaDaConta = (contaId: string, pasta: string = pastaDeDados()): string => join(pasta, "contas", contaId);

/**
 * A instalação é a extensão do Claude Desktop (`.mcpb`)? O manifest define `IG_INSTALACAO=extensao`.
 * Muda só as frases: na extensão o token se cadastra no campo dela, não pelo terminal.
 */
export function ehExtensao(env: Record<string, string | undefined> = process.env): boolean {
  return lerCampo(env, "IG_INSTALACAO").toLowerCase() === "extensao";
}

/**
 * Plugin: a instalação é o plugin do Claude Code (marketplace `instagram-claude`)? O `.mcp.json` do plugin define `IG_INSTALACAO=plugin`.
 * O plugin se comporta como a cópia da aba Code de antes (`ehExtensao()` é falso): lê o cofre, abre formulário, não sincroniza os
 * campos da extensão. Muda só as frases: o token e a chave do Uploadcare não se cadastram pelo terminal.
 */
export function ehPlugin(env: Record<string, string | undefined> = process.env): boolean {
  return lerCampo(env, "IG_INSTALACAO").toLowerCase() === "plugin";
}

/**
 * Quais eras do protocolo MCP o servidor fala por stdio.
 * 0.5.0: o padrão passa a ser servir as duas, a de 2026 e a de 2025 (o formulário do app, que pede o "sim" num passo só,
 * foi provado na aba Code na de 2026). Até a 0.4.26 o padrão era só a de 2025: na de 2026 o cartão de confirmação
 * aparecia no chat do Desktop mas NÃO na aba Code (10/11/2026). Agora a aba Code recebe o formulário, e o cartão continua
 * para o app que declara tela e não declara formulário.
 * `IG_PROTOCOLO=2025` volta a servir só a de 2025 (o jeito de voltar atrás, só variável de ambiente: sem campo na
 * extensão); o antigo `moderno` continua valendo as duas.
 */
export function servirAsDuasEras(env: Record<string, string | undefined> = process.env): boolean {
  return lerCampo(env, "IG_PROTOCOLO").toLowerCase() !== "2025";
}
