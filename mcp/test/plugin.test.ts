// O plugin do Claude Code: o repositório é o próprio marketplace (`instagram-claude`), o plugin vai num zip anexado à release
// (fonte "archive", com a versão na entrada do marketplace.json da raiz), e o servidor com
// IG_INSTALACAO=plugin se comporta como a cópia da aba Code (cofre, formulário, sem sincronia dos campos da extensão).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MENSAGEM_SEM_TOKEN_NO_PLUGIN } from "../src/cofre.ts";
import { ehExtensao, ehPlugin, lerCampo, lerConfig } from "../src/config.ts";
import { FRASES } from "../src/erros.ts";
import { COMANDOS_DO_PLUGIN } from "../src/escrita.ts";
import { mensagemSemUploadcare } from "../src/hospedagem.ts";
import { instrucoes } from "../src/servidor.ts";
import { sincronizarComACodeTab } from "../src/sincronia.ts";
import { sincronizarWebhookComACodeTab } from "../src/webhook-fila.ts";
import { marketplaceJson, mcpJson, montarPlugin, pluginJson, urlDoPluginZip } from "../scripts/plugin.mjs";
import { arquivosDaSkill, CAMINHO_MARKETPLACE, CAMINHO_PLUGIN_ZIP, conferirMarketplace, conferirPluginZip } from "../scripts/lancamento/conferencia.mjs";
import { gerarArquivosDaRelease, gerarPluginZip, gravarMarketplace, tagExiste } from "../scripts/lancamento/pacote.mjs";
import { conectarCliente, montar } from "./ajuda.ts";
import { erroMeta } from "./graph-falsa.ts";

const RAIZ = fileURLToPath(new URL("../..", import.meta.url));
const lerJson = (caminho: string) => JSON.parse(readFileSync(caminho, "utf8"));

describe("o plugin: a raiz montada, o zip da release e o marketplace.json da raiz", () => {
  let area: string;
  let raiz: string;
  beforeEach(() => {
    area = mkdtempSync(join(tmpdir(), "plugin-teste-"));
    raiz = join(area, "repo");
    mkdirSync(join(raiz, "mcp", "mcpb", "server"), { recursive: true });
    writeFileSync(join(raiz, "mcp", "package.json"), JSON.stringify({ name: "instagram-mcp", version: "7.8.9" }));
    writeFileSync(join(raiz, "mcp", "mcpb", "server", "index.mjs"), "// servidor compilado de mentira\n");
    cpSync(join(RAIZ, "skill"), join(raiz, "skill"), { recursive: true });
    cpSync(join(RAIZ, "LICENSE"), join(raiz, "LICENSE"));
  });
  afterEach(() => rmSync(area, { recursive: true, force: true }));

  it("monta a raiz do plugin com os arquivos esperados, e só eles (sem código-fonte nem marketplace)", () => {
    const saida = join(area, "saida");
    const { versao, arquivos } = montarPlugin({ raiz, saida });
    assert.equal(versao, "7.8.9");
    const skill = arquivosDaSkill(join(raiz, "skill")).map((a) => `skills/instagram-app-meta/${a}`);
    assert.deepEqual(arquivos, [".claude-plugin/plugin.json", ".mcp.json", "LICENSE", "README.md", "server/index.mjs", ...skill].sort());
    assert.ok(arquivos.every((a) => !/\.ts$|node_modules|package\.json|\.mcpb|\.skill$|marketplace/.test(a)), "nada de código-fonte, pacote nem marketplace");
  });

  it("plugin.json sem version (ela mora na entrada do marketplace) e .mcp.json em modo plugin, sem token", () => {
    const saida = join(area, "saida");
    montarPlugin({ raiz, saida });
    const pj = lerJson(join(saida, ".claude-plugin/plugin.json"));
    assert.equal(pj.name, "instagram");
    assert.ok(!("version" in pj), "a doc manda não declarar a versão nos dois lugares");
    assert.equal(pj.author.name, "Thales Laray");
    assert.equal(pj.license, "MIT");
    assert.equal(pj.repository, "https://github.com/thaleslaray/instagram-claude");
    assert.deepEqual(Object.keys(pj.userConfig), ["uploadcare_public_key", "webhook_url", "webhook_token", "webhook_admin_secret"]);
    for (const campo of Object.values(pj.userConfig) as Array<{ required: boolean; sensitive?: boolean }>) assert.equal(campo.required, false);
    // 0.12.1: os dois segredos do Worker vão protegidos (cofre do Claude Code); a chave do Uploadcare e o endereço não são segredo.
    assert.equal(pj.userConfig.webhook_token.sensitive, true);
    assert.equal(pj.userConfig.webhook_admin_secret.sensitive, true);
    assert.notEqual(pj.userConfig.uploadcare_public_key.sensitive, true);
    assert.notEqual(pj.userConfig.webhook_url.sensitive, true);
    assert.ok(!Object.keys(pj.userConfig).some((k) => /^(token|ig_token)$/.test(k)), "o token do Instagram não vai no userConfig");
    const mcp = lerJson(join(saida, ".mcp.json"));
    assert.deepEqual(mcp.mcpServers.instagram, {
      command: "node",
      args: ["${CLAUDE_PLUGIN_ROOT}/server/index.mjs"],
      env: {
        IG_INSTALACAO: "plugin",
        IG_UPLOADCARE_PUBLIC_KEY: "${user_config.uploadcare_public_key}",
        IG_WEBHOOK_URL: "${user_config.webhook_url}",
        IG_WEBHOOK_TOKEN: "${user_config.webhook_token}",
        IG_WEBHOOK_ADMIN_SECRET: "${user_config.webhook_admin_secret}",
      },
    });
    assert.doesNotMatch(readFileSync(join(saida, ".mcp.json"), "utf8"), /IG_TOKEN|EAA/);
  });

  it("o marketplace.json aponta para o zip da release da versão, com sha256 fixado e version na entrada", () => {
    const sha = "a".repeat(64);
    const mk = marketplaceJson("7.8.9", sha);
    assert.equal(mk.name, "instagram-claude");
    assert.equal(mk.owner.name, "Thales Laray");
    assert.equal(mk.plugins.length, 1);
    assert.deepEqual(mk.plugins[0].source, { source: "archive", url: "https://github.com/thaleslaray/instagram-claude/releases/download/v7.8.9/instagram-plugin.zip", sha256: sha });
    assert.equal(mk.plugins[0].name, "instagram");
    assert.equal(mk.plugins[0].version, "7.8.9");
    assert.equal(urlDoPluginZip("7.8.9"), mk.plugins[0].source.url);
  });

  it("copia o servidor e a skill idênticos, e o LICENSE do repositório", () => {
    const saida = join(area, "saida");
    montarPlugin({ raiz, saida });
    assert.equal(readFileSync(join(saida, "server/index.mjs"), "utf8"), "// servidor compilado de mentira\n");
    for (const a of arquivosDaSkill(join(raiz, "skill"))) {
      assert.equal(readFileSync(join(saida, "skills/instagram-app-meta", a), "utf8"), readFileSync(join(raiz, "skill", a), "utf8"), a);
    }
    assert.equal(readFileSync(join(saida, "LICENSE"), "utf8"), readFileSync(join(raiz, "LICENSE"), "utf8"));
    const leia = readFileSync(join(saida, "README.md"), "utf8");
    for (const parte of ["/plugin marketplace add thaleslaray/instagram-claude\n", "/plugin install instagram@instagram-claude", "atualização automática", "claude mcp remove instagram -s user", "página de contas", "Node 22"]) {
      assert.ok(leia.includes(parte), parte);
    }
  });

  it("sem LICENSE no repositório, a saída não leva LICENSE nem o campo license", () => {
    rmSync(join(raiz, "LICENSE"));
    const saida = join(area, "saida");
    const { arquivos } = montarPlugin({ raiz, saida });
    assert.ok(!arquivos.includes("LICENSE"));
    assert.ok(!("license" in lerJson(join(saida, ".claude-plugin/plugin.json"))));
  });

  it("rodar de novo refaz a saída; sem o build, ou numa pasta que não é saída anterior, recusa", () => {
    const saida = join(area, "saida");
    montarPlugin({ raiz, saida });
    writeFileSync(join(saida, "sobra.txt"), "x");
    montarPlugin({ raiz, saida });
    assert.ok(!existsSync(join(saida, "sobra.txt")));
    const alheia = join(area, "alheia");
    mkdirSync(alheia);
    writeFileSync(join(alheia, "meu.txt"), "não apague");
    assert.throws(() => montarPlugin({ raiz, saida: alheia }), /não é uma saída anterior/);
    assert.ok(existsSync(join(alheia, "meu.txt")));
    rmSync(join(raiz, "mcp", "mcpb", "server", "index.mjs"));
    assert.throws(() => montarPlugin({ raiz, saida }), /npm run build/);
  });

  it("o zip é reproduzível, tem a raiz do plugin no topo, passa na conferência e o marketplace bate com ele", () => {
    const um = gerarPluginZip(raiz);
    const zip = join(raiz, CAMINHO_PLUGIN_ZIP);
    const entradas = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n").filter(Boolean);
    assert.ok(entradas.includes(".claude-plugin/plugin.json") && entradas.includes(".mcp.json") && entradas.includes("server/index.mjs"));
    assert.ok(entradas.every((e) => !e.startsWith("plugin/")), "a raiz do plugin é o topo do zip");
    assert.deepEqual(conferirPluginZip(zip, raiz), []);
    const dois = gerarPluginZip(raiz);
    assert.equal(dois.sha256, um.sha256, "mesmo build, mesmo SHA-256 (datas e ordem fixas)");
    gravarMarketplace(raiz, um.versao, um.sha256);
    assert.deepEqual(conferirMarketplace(raiz, { exigirPacote: true }), []);
    writeFileSync(join(raiz, "mcp", "mcpb", "server", "index.mjs"), "// outro build\n");
    gerarPluginZip(raiz);
    assert.match(conferirMarketplace(raiz, { exigirPacote: true }).join("\n"), /sha256 .* esperava/);
    assert.deepEqual(conferirMarketplace(raiz), [], "no dia a dia só a forma é conferida (a entrada aponta para a última release)");
  });

  it("a conferência acusa plugin.json com version, marketplace torto e versão diferente da do conector", () => {
    const { sha256 } = gerarPluginZip(raiz);
    gravarMarketplace(raiz, "7.8.8", sha256);
    assert.match(conferirMarketplace(raiz, { exigirPacote: true }).join("\n"), /version 7\.8\.8, esperava 7\.8\.9/);
    const caminho = join(raiz, CAMINHO_MARKETPLACE);
    const mk = lerJson(caminho);
    mk.plugins[0].source = { source: "github", repo: "x/y" };
    writeFileSync(caminho, JSON.stringify(mk));
    const p = conferirMarketplace(raiz).join("\n");
    assert.match(p, /esperava "archive"/);
    assert.match(p, /sha256 ausente/);
    rmSync(caminho);
    assert.deepEqual(conferirMarketplace(raiz), [], "antes da primeira versão com plugin, sem marketplace.json não é problema no dia a dia");
    assert.match(conferirMarketplace(raiz, { exigirPacote: true }).join("\n"), /não existe/);
    // Um zip com plugin.json declarando version é recusado.
    const torto = join(area, "torto");
    mkdirSync(join(torto, ".claude-plugin"), { recursive: true });
    writeFileSync(join(torto, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "instagram", version: "7.8.9" }));
    const zipTorto = join(area, "torto.zip");
    execFileSync("zip", ["-q", "-r", zipTorto, "."], { cwd: torto });
    const problemas = conferirPluginZip(zipTorto, raiz).join("\n");
    assert.match(problemas, /declara version/);
    assert.match(problemas, /falta \.mcp\.json/);
  });

  it("o marketplace.json só é reescrito numa versão ainda sem tag", () => {
    writeFileSync(join(raiz, "mcp", "instagram-mcp.mcpb"), "pacote");
    const r = gerarArquivosDaRelease(raiz, { marketplace: false });
    assert.equal(r.marketplaceEscrito, false);
    assert.ok(!existsSync(join(raiz, CAMINHO_MARKETPLACE)));
    assert.ok(existsSync(join(raiz, CAMINHO_PLUGIN_ZIP)));
    assert.equal(gerarArquivosDaRelease(raiz, { marketplace: true }).marketplaceEscrito, true);
    assert.equal(lerJson(join(raiz, CAMINHO_MARKETPLACE)).plugins[0].version, "7.8.9");
    // Sem git (sem tag nenhuma), vale como versão nova.
    assert.equal(tagExiste(raiz, "7.8.9"), false);
  });

  it("toda variável do .mcp.json que aponta para o userConfig aponta para um campo declarado", () => {
    const declarados = Object.keys(pluginJson(false).userConfig);
    const env = mcpJson().mcpServers.instagram.env as Record<string, string>;
    for (const valor of Object.values(env)) {
      const m = /^\$\{user_config\.(\w+)\}$/.exec(valor);
      if (m) assert.ok(declarados.includes(m[1]!), valor);
    }
  });
});

describe("servidor com IG_INSTALACAO=plugin: como a cópia da aba Code, com frases do plugin", () => {
  const antes = process.env.IG_INSTALACAO;
  beforeEach(() => {
    process.env.IG_INSTALACAO = "plugin";
  });
  afterEach(() => {
    if (antes === undefined) delete process.env.IG_INSTALACAO;
    else process.env.IG_INSTALACAO = antes;
  });

  it("ehPlugin é verdadeiro e ehExtensao é falso", () => {
    assert.equal(ehPlugin(), true);
    assert.equal(ehExtensao(), false);
    assert.equal(ehPlugin({ IG_INSTALACAO: "Plugin" }), true);
    assert.equal(ehPlugin({ IG_INSTALACAO: "extensao" }), false);
    assert.equal(ehPlugin({}), false);
  });

  it("opção do plugin em branco (vazia ou o marcador cru) conta como vazia: segue o cofre e a configuração de hoje", () => {
    assert.equal(lerCampo({ IG_UPLOADCARE_PUBLIC_KEY: "${user_config.uploadcare_public_key}" }, "IG_UPLOADCARE_PUBLIC_KEY"), "");
    assert.equal(lerCampo({ IG_WEBHOOK_URL: "" }, "IG_WEBHOOK_URL"), "");
    assert.equal(lerCampo({ IG_WEBHOOK_URL: " https://w.exemplo.workers.dev " }, "IG_WEBHOOK_URL"), "https://w.exemplo.workers.dev");
  });

  it("não sincroniza os campos da extensão (token, webhook) com o cofre", async () => {
    const executar = async () => {
      throw new Error("o plugin não pode tocar no cofre pela sincronia");
    };
    const env = { IG_INSTALACAO: "plugin", IG_TOKEN: "EAAtokenfalso", IG_WEBHOOK_URL: "https://w.exemplo.workers.dev", IG_WEBHOOK_TOKEN: "x".repeat(20) };
    assert.equal(await sincronizarComACodeTab(lerConfig({}), { executar, plataforma: "darwin", env, caminhoConfiguracao: "/nao-existe/configuracao.json" }), null);
    assert.equal(await sincronizarWebhookComACodeTab(lerConfig({}), { executar, plataforma: "darwin", env, caminhoConfiguracao: "/nao-existe/configuracao.json" }), null);
  });

  it("sem token: manda para a página de contas ou o campo da extensão, sem npm run; o token nunca vai no userConfig", async () => {
    const m = await montar({ token: null });
    const c = await conectarCliente(m.ctx);
    try {
      const r = (await c.cliente.callTool({ name: "ig_conta", arguments: {} })) as unknown as { content: Array<{ text?: string }> };
      const t = r.content.map((b) => b.text ?? "").join("\n");
      assert.equal(t, MENSAGEM_SEM_TOKEN_NO_PLUGIN);
      assert.doesNotMatch(t, /npm run/);
    } finally {
      await c.fechar();
      await m.fechar();
    }
  });

  it("token recusado (190) e Uploadcare em branco falam do plugin, não do terminal", async () => {
    const m = await montar({ token: "EAAtokenfalso" });
    m.graphFalsa.padrao(erroMeta(190, "Invalid OAuth access token"));
    const c = await conectarCliente(m.ctx);
    try {
      const r = (await c.cliente.callTool({ name: "ig_conta", arguments: {} })) as unknown as { content: Array<{ text?: string }> };
      const t = r.content.map((b) => b.text ?? "").join("\n");
      assert.match(t, /Token inválido ou revogado \(190\)/);
      assert.match(t, /página de contas/);
      assert.ok(!t.startsWith(FRASES.token));
      assert.doesNotMatch(t, /npm run|EAAtokenfalso/);
    } finally {
      await c.fechar();
      await m.fechar();
    }
    assert.match(mensagemSemUploadcare(), /opções do plugin instagram/);
    assert.doesNotMatch(mensagemSemUploadcare(), /IG_UPLOADCARE_PUBLIC_KEY|extensão/);
  });

  it("as instruções do servidor trocam só a linha do token; ig_estado_do_token sem formulário ensina o plugin", async () => {
    const plugin = instrucoes(false, true);
    assert.ok(plugin.includes("ig_gerenciar_contas"));
    assert.ok(!plugin.includes("npm run guardar-token"));
    assert.equal(plugin.split("\n").length, instrucoes(false).split("\n").length);
    const m = await montar({ token: "EAAtokenfalso" });
    const c = await conectarCliente(m.ctx);
    try {
      const r = (await c.cliente.callTool({ name: "ig_estado_do_token", arguments: {} })) as unknown as { structuredContent?: { para_o_claude?: string } };
      const frase = r.structuredContent?.para_o_claude ?? "";
      assert.match(frase, /plugin `instagram` já está instalado/);
      for (const comando of COMANDOS_DO_PLUGIN) assert.ok(!frase.includes(comando), "no próprio plugin não manda instalar");
    } finally {
      await c.fechar();
      await m.fechar();
    }
  });
});
