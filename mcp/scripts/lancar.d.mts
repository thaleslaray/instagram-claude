// Tipos mínimos para o teste (test/lancamento.test.ts) importar o lançamento, que é JavaScript.
export const ARQUIVOS_DA_VERSAO: string[];
export const ARQUIVOS_DO_PREPARAR: string[];
export const ARQUIVOS_DO_COMMIT: string[];
export function trocarVersaoNosArquivos(antiga: string, nova: string, raiz?: string): void;
export function acrescentarAoChangelog(caminho: string, tag: string, notas: string, hoje?: Date): void;
export function passosDoEnvio(tag: string, notas: string, mensagem: string, raiz?: string): { comando: string; args: string[]; desfazerDepois: string }[];
export function problemasDoMarketplaceDoMain(mkt: unknown, versao: string, hashDoZip: string): string[];
