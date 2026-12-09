// Faz o papel de UMA cópia do servidor (um processo de verdade) disputando a autorização com outras cópias, para
// v080-simplificar.test.ts. Uso: node test/copia-do-servidor.ts <arquivo> <quem> <tentativas>. Escreve `{quem, ok}` no stdout.
// Todas as cópias tentam as mesmas 40 pessoas, na mesma ordem: a disputa é de verdade. Nada de rede.

import { Autorizacoes } from "../src/autorizacao.ts";
import { RegistroAcoes } from "../src/registro-acoes.ts";
import { CONTA_TESTE } from "./graph-falsa.ts";

const [caminho, quem, tentativas] = process.argv.slice(2) as [string, string, string];
const autorizacoes = new Autorizacoes(new RegistroAcoes(`${caminho}.log`), caminho, Date.now, () => CONTA_TESTE.id);
let ok = 0;
for (let i = 0; i < Number(tentativas); i++) {
  const id = `1784100000000${String(i % 40).padStart(3, "0")}`;
  const r = await autorizacoes.reservar(id);
  if (r.ok) {
    await autorizacoes.confirmarEnvio(id, null, "dm", r.id);
    ok++;
  }
}
console.log(JSON.stringify({ quem, ok }));
