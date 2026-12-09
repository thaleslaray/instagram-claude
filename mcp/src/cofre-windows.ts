// Cofre do Windows: o token fica num arquivo `%APPDATA%\instagram-mcp\token.dpapi`, cifrado pela proteção de dados do
// Windows (DPAPI, escopo CurrentUser: só o mesmo usuário, neste computador, decifra). Tudo pelo `powershell.exe`.
// Regras iguais às do Keychain: o token NUNCA vai na linha de comando (lista de processos); entra pela ENTRADA PADRÃO do
// PowerShell, e na leitura volta só pelo stdout, para o processo do servidor. Todo código recebe um `Executor`.
// Nada aqui foi provado num Windows de verdade: os testes usam um executor falso.

import { CONTA_TOKEN, CONTA_TOKENS_EXTRAS, type Cofre } from "./cofre.ts";
import { pastaDeDados } from "./config.ts";
import { registrar } from "./segredos.ts";
import { executarReal, type Executor } from "./sistema.ts";

export const ARQUIVO_TOKEN_WINDOWS = "token.dpapi";

/** O arquivo cifrado do token, no Windows (padrão: `%APPDATA%\instagram-mcp\token.dpapi`). */
export const caminhoDoTokenNoWindows = (): string => `${pastaDeDados("win32")}\\${ARQUIVO_TOKEN_WINDOWS}`;
export const ARQUIVO_TOKENS_EXTRAS_WINDOWS = "tokens-extras.dpapi";

/** 0.10.0: o arquivo cifrado dos tokens que a página de contas adicionou (padrão: `%APPDATA%\\instagram-mcp\\tokens-extras.dpapi`). */
export const caminhoDosExtrasNoWindows = (): string => `${pastaDeDados("win32")}\\${ARQUIVO_TOKENS_EXTRAS_WINDOWS}`;

const ARGS_POWERSHELL = ["-NoProfile", "-NonInteractive", "-Command"] as const;

/** Texto entre aspas simples do PowerShell (aspa simples dentro vira duas). */
const paraPowerShell = (texto: string): string => `'${texto.replaceAll("'", "''")}'`;

export function roteiroDeLeitura(caminho: string): string {
  const arq = paraPowerShell(caminho);
  return (
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    `if(-not (Test-Path -LiteralPath ${arq})){exit 44};` +
    `$p=[System.IO.File]::ReadAllBytes(${arq});` +
    "$b=[System.Security.Cryptography.ProtectedData]::Unprotect($p,$null,'CurrentUser');" +
    "[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($b))"
  );
}

/** O roteiro só lê o token da entrada padrão: o valor nunca está no texto do roteiro. */
export function roteiroDeGravacao(caminho: string): string {
  const arq = paraPowerShell(caminho);
  return (
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$t=[Console]::In.ReadToEnd().Trim();" +
    "$b=[System.Text.Encoding]::UTF8.GetBytes($t);" +
    "$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser');" +
    `New-Item -ItemType Directory -Force -Path (Split-Path -Parent ${arq}) | Out-Null;` +
    `[System.IO.File]::WriteAllBytes(${arq},$p)`
  );
}

export interface OpcoesCofreWindows {
  executar?: Executor;
  /** Qual item o arquivo guarda (padrão: o token do campo). Só serve para conferir a gravação lendo de volta. */
  conta?: string;
  /** Troca o arquivo (só os testes). */
  caminho?: string;
}

/** Lê o token do arquivo DPAPI. Sem shell; o valor só existe em memória. */
export class CofreWindows implements Cofre {
  #executar: Executor;
  #caminho: string;
  constructor(opcoes: OpcoesCofreWindows = {}) {
    this.#executar = opcoes.executar ?? executarReal;
    this.#caminho = opcoes.caminho ?? caminhoDoTokenNoWindows();
  }

  async ler(conta: string): Promise<string | null> {
    if (conta !== CONTA_TOKEN && conta !== CONTA_TOKENS_EXTRAS) return null;
    const r = await this.#executar("powershell.exe", [...ARGS_POWERSHELL, roteiroDeLeitura(this.#caminho)]);
    if (r.codigo === 44) return null;
    if (r.codigo !== 0) {
      // A saída do PowerShell fica de fora da mensagem de propósito.
      throw new Error(`Não consegui ler o token guardado no Windows (powershell saiu com código ${r.codigo}).`);
    }
    const valor = r.stdout.trim();
    if (valor === "") return null;
    registrar(valor);
    return valor;
  }
}

/** Cifra e grava pela entrada padrão do PowerShell, lê de volta e compara. O valor só pode ser o de um token (sem espaço, aspa ou barra). */
export async function gravarNoCofreDoWindows(valor: string, opcoes: OpcoesCofreWindows = {}): Promise<void> {
  const executar = opcoes.executar ?? executarReal;
  const caminho = opcoes.caminho ?? caminhoDoTokenNoWindows();
  if (valor === "" || /["'\\\s\u0000-\u001f]/.test(valor)) throw new Error("O valor tem caracteres que não posso gravar com segurança. Nada foi guardado.");
  registrar(valor);
  const r = await executar("powershell.exe", [...ARGS_POWERSHELL, roteiroDeGravacao(caminho)], valor);
  if (r.codigo !== 0) throw new Error(`O PowerShell recusou gravar o token (código ${r.codigo}; a mensagem dele foi omitida para não arriscar mostrar o valor).`);
  const lido = await new CofreWindows({ executar, caminho }).ler(opcoes.conta ?? CONTA_TOKEN);
  if (lido !== valor) throw new Error("Gravei o token, mas o valor lido de volta é diferente. Nada foi confirmado.");
}

/** 0.10.0: apaga o arquivo cifrado (quando a última conta da página é removida). Arquivo que não existe não é erro. */
export async function apagarDoCofreDoWindows(opcoes: OpcoesCofreWindows = {}): Promise<void> {
  const executar = opcoes.executar ?? executarReal;
  const caminho = opcoes.caminho ?? caminhoDoTokenNoWindows();
  const r = await executar("powershell.exe", [...ARGS_POWERSHELL, `Remove-Item -LiteralPath ${paraPowerShell(caminho)} -Force -ErrorAction SilentlyContinue`]);
  if (r.codigo !== 0) throw new Error(`O PowerShell recusou apagar o arquivo (código ${r.codigo}).`);
}
