#!/usr/bin/env node
// Entrada do servidor por stdio. stdout é do protocolo: todo log vai para stderr.

import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { escolherCofre } from "./cofre.ts";
import { descobertaDoContexto, migrarArquivosDeAntes, type RegistroDeContas } from "./contas.ts";
import { escolherArmazemDeExtras } from "./tokens-extras.ts";
import { CAMINHO_CONFIGURACAO_PADRAO, gravarContasSalvas, lerContasQueSairam, lerContasSalvas, lerContasVersao, lerContaSalva, sincronizarComACodeTab } from "./sincronia.ts";
import { executarReal } from "./sistema.ts";
import { CAMINHO_AUTORIZACAO_PADRAO } from "./autorizacao.ts";
import { ambienteDoProcesso, ehBaseLocal, ehExtensao, lerConfig, pastaDeDados, servirAsDuasEras } from "./config.ts";
import { criarContexto, partida } from "./contexto.ts";
import { ClienteGraph } from "./graph.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { criarHospedagemDoAmbiente } from "./hospedagem.ts";
import { lerPolitica } from "./perfis.ts";
import { log } from "./log.ts";
import { criarWebhookDoAmbiente, sincronizarWebhookComACodeTab } from "./webhook-fila.ts";
import { fabricaDeServidor, NOME_SERVIDOR } from "./servidor.ts";

function iniciar(): void {
  // 0.8.1: sem IG_ACCOUNT_ID no ambiente, vale o IG ID que a cópia da extensão guardou (com a Graph falsa, nunca lê o arquivo do dono).
  const config = lerConfig(ambienteDoProcesso(), ehBaseLocal(ambienteDoProcesso().IG_GRAPH_BASE ?? "") ? null : lerContaSalva());
  const politica = lerPolitica();
  const cofre = escolherCofre(config);
  const hospedagem = criarHospedagemDoAmbiente();
  // Com a Graph falsa em 127.0.0.1 (só o autoteste e os testes), o arquivo da autorização vai para uma pasta temporária:
  // nada de teste lê, muda ou apaga o arquivo de verdade do dono. Com a Meta de verdade, a pasta do usuário.
  const caminhoAutorizacao = ehBaseLocal(config.graphBase) ? join(tmpdir(), `instagram-mcp-teste-${process.pid}`, "autorizacao.json") : CAMINHO_AUTORIZACAO_PADRAO;
  // 0.10.0: as contas vêm da descoberta: para cada token (os do campo da extensão e os que a página de contas adicionou), /me e
  // /me/assigned_instagram_accounts. As ferramentas esperam por ela.
  // Com a Graph falsa, as pastas por conta, a lista guardada e os tokens da página ficam numa pasta temporária ou em memória: nada toca
  // a pasta de dados nem o cofre do dono.
  const local = ehBaseLocal(config.graphBase);
  const pasta = local ? join(tmpdir(), `instagram-mcp-teste-${process.pid}`) : pastaDeDados();
  const caminhoConfiguracao = local ? join(pasta, "configuracao.json") : CAMINHO_CONFIGURACAO_PADRAO;
  const ctx = criarContexto(config, new ClienteGraph({ config, cofre }), cofre, hospedagem, undefined, { caminhoAutorizacao, caminhoConfiguracao, armazemDeExtras: escolherArmazemDeExtras(config) });
  // 0.10.1: a lista guardada e as contas que já tinham saído, lidas ANTES da primeira descoberta regravar o arquivo: é com elas que se vê quem sumiu.
  if (!local) ctx.contas.conhecidasDeAntes = [...lerContasSalvas(), ...lerContasQueSairam()];
  void ctx.contas.descobrir(descobertaDoContexto(ctx, pasta), (registro) => depoisDaDescoberta(registro, config.contaId, pasta, local));
  // 0.10.0: a página de contas de outra cópia (Desktop e aba Code rodam separadas) sobe `contas_versao`: aqui se confere antes de resolver uma conta.
  ctx.contas.ligarVersao(() => lerContasVersao(caminhoConfiguracao));
  // 0.8.1: a cópia da extensão guarda o token do campo (e o IG ID) onde a cópia da aba Code os acha. Nunca derruba nem imprime o valor.
  ctx.sincronia = sincronizarComACodeTab(config, { executar: executarReal, env: ambienteDoProcesso() });
  // 0.11.0: o webhook com fila. O campo da extensão manda; sem ele vale o que a extensão guardou (com a Graph falsa, nunca lê os arquivos do dono).
  const webhookDoAmbiente = { executar: executarReal, env: ambienteDoProcesso(), lerGuardado: !ehBaseLocal(config.graphBase) };
  ctx.webhook = criarWebhookDoAmbiente(webhookDoAmbiente);
  void sincronizarWebhookComACodeTab(config, webhookDoAmbiente);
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
  log(`[${NOME_SERVIDOR}] no ar por stdio (Graph ${config.graphVersao}, perfil ${politica.perfil}, protocolo ${moderno ? "2026 e 2025" : "2025"})`);
  void partida(ctx);
  // 0.8.0: a autorização sobrevive a reinício. Retoma a que está no prazo (a vencida o arquivo apaga).
  // (O arquivo da versão 1 só se lê depois de achar a conta dele, por isso depois da descoberta.)
  void ctx.contas.esperar().catch(() => undefined).then(() => ctx.autorizacoes.retomar()).then(
    (a) => {
      if (a) log(`[${NOME_SERVIDOR}] autorização ${a.id} retomada: ${a.usadas} de ${a.limite} respostas usadas, vale até ${a.ate}`);
    },
    (erro) => log(`[${NOME_SERVIDOR}] não consegui ler a autorização: ${erro instanceof Error ? erro.message : String(erro)}`),
  );
}

/**
 * 0.10.0: o que se faz depois de achar as contas. Move publicacoes.json e privados.json (de antes, de uma conta só) para `contas/<id>/` da
 * conta que estava configurada (ou a primeira), e guarda a lista em configuracao.json (só na cópia da extensão). Nunca derruba nada.
 */
function depoisDaDescoberta(registro: RegistroDeContas, configurada: string, pasta: string, local: boolean): void {
  const contas = registro.contas;
  // Sem conta e sem token que funcione (a leitura falhou por inteiro): nada a guardar, a lista de antes continua valendo.
  if (local || (contas.length === 0 && !registro.tokens.some((t) => t.ok))) return;
  try {
    const { conta, movidos } = migrarArquivosDeAntes(contas, configurada === "" ? null : configurada, pasta);
    if (movidos.length > 0) log(`[${NOME_SERVIDOR}] ${movidos.join(" e ")} agora ${movidos.length === 1 ? "mora" : "moram"} na pasta da conta ${conta}.`);
  } catch (erro) {
    log(`[${NOME_SERVIDOR}] não consegui mover os arquivos de antes para a pasta da conta: ${erro instanceof Error ? erro.message : String(erro)}. Tento de novo na próxima partida.`);
  }
  try {
    if (ehExtensao()) {
      const guardar = registro.paraGuardar();
      gravarContasSalvas(guardar.contas, undefined, guardar.saidas);
    }
  } catch (erro) {
    log(`[${NOME_SERVIDOR}] não consegui guardar a lista de contas: ${erro instanceof Error ? erro.message : String(erro)}`);
  }
}

try {
  iniciar();
} catch (erro) {
  log(`[${NOME_SERVIDOR}] não iniciou: ${erro instanceof Error ? erro.message : String(erro)}`);
  process.exit(1);
}
