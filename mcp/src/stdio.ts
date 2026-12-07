#!/usr/bin/env node
// Entrada do servidor por stdio. stdout é do protocolo: todo log vai para stderr.

import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { escolherCofre } from "./cofre.ts";
import { CAMINHO_AUTORIZACAO_PADRAO } from "./autorizacao.ts";
import { ehBaseLocal, lerConfig, servirAsDuasEras } from "./config.ts";
import { criarContexto, partida } from "./contexto.ts";
import { ClienteGraph } from "./graph.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { criarHospedagemDoAmbiente } from "./hospedagem.ts";
import { lerPolitica } from "./perfis.ts";
import { log } from "./log.ts";
import { fabricaDeServidor, NOME_SERVIDOR } from "./servidor.ts";

function iniciar(): void {
  const config = lerConfig();
  const politica = lerPolitica();
  const cofre = escolherCofre(config);
  const hospedagem = criarHospedagemDoAmbiente();
  // Com a Graph falsa em 127.0.0.1 (só o autoteste e os testes), o arquivo da autorização vai para uma pasta temporária:
  // nada de teste lê, muda ou apaga o arquivo de verdade do dono. Com a Meta de verdade, a pasta do usuário.
  const caminhoAutorizacao = ehBaseLocal(config.graphBase) ? join(tmpdir(), `instagram-mcp-teste-${process.pid}`, "autorizacao.json") : CAMINHO_AUTORIZACAO_PADRAO;
  const ctx = criarContexto(config, new ClienteGraph({ config, cofre }), cofre, hospedagem, undefined, { caminhoAutorizacao });
  const fabrica = fabricaDeServidor(ctx, [], { politica });
  const moderno = servirAsDuasEras();
  if (moderno) {
    serveStdio(fabrica, { onerror: (erro) => log(`[${NOME_SERVIDOR}] ${erro.message}`) });
  } else {
    // Só a era de 2025 (IG_PROTOCOLO=2025, ver servirAsDuasEras): um servidor só, ligado direto ao transporte.
    const transporte = new StdioServerTransport();
    transporte.onerror = (erro) => log(`[${NOME_SERVIDOR}] ${erro.message}`);
    void fabrica().connect(transporte);
  }
  log(`[${NOME_SERVIDOR}] no ar por stdio (conta ${config.contaId}, Graph ${config.graphVersao}, perfil ${politica.perfil}, protocolo ${moderno ? "2026 e 2025" : "2025"})`);
  void partida(ctx);
  // 0.8.0: a autorização sobrevive a reinício. Retoma a que está no prazo (a vencida o arquivo apaga).
  void ctx.autorizacoes.retomar().then(
    (a) => {
      if (a) log(`[${NOME_SERVIDOR}] autorização ${a.id} retomada: ${a.usadas} de ${a.limite} respostas usadas, vale até ${a.ate}`);
    },
    (erro) => log(`[${NOME_SERVIDOR}] não consegui ler a autorização: ${erro instanceof Error ? erro.message : String(erro)}`),
  );
}

try {
  iniciar();
} catch (erro) {
  log(`[${NOME_SERVIDOR}] não iniciou: ${erro instanceof Error ? erro.message : String(erro)}`);
  process.exit(1);
}
