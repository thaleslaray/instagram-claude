// A versão deste Worker. Tem de ser IGUAL à versão do conector (mcp/src/versao.ts): o `npm run lancar -- preparar` troca as duas juntas.
// O conector lê este número em `GET /estado` (campo `versao`) e avisa quando o Worker publicado está atrasado.
export const VERSAO_DO_WORKER = "0.11.1";
