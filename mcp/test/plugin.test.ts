// O plugin do Claude Code: o script monta a árvore do repositório público (marketplace `instagram-claude`) e o servidor com
// IG_INSTALACAO=plugin se comporta como a cópia da aba Code (cofre, formulário, sem sincronia dos campos da extensão).

import assert from "node:assert/strict";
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
import { mcpJson, montarPlugin, pluginJson } from "../scripts/plugin.mjs";
import { arquivosDaSkill } from "../scripts/lancamento/conferencia.mjs";
import { conectarCliente, montar } from "./ajuda.ts";
import { erroMeta } from "./graph-falsa.ts";

const RAIZ = fileURLToPath(new URL("../..", import.meta.url));
const lerJson = (caminho: string) => JSON.parse(readFileSync(caminho, "utf8"));

describe("npm run plugin: a árvore do repositório público", () => {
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

  it("gera os arquivos esperados, e só eles (sem código-fonte)", () => {
    const saida = join(area, "saida");
    const { versao, arquivos } = montarPlugin({ raiz, saida });
    assert.equal(versao, "7.8.9");
    const skill = arquivosDaSkill(join(raiz, "skill")).map((a) => `plugins/instagram/skills/instagram-app-meta/${a}`);
    assert.deepEqual(
      arquivos,
      [".claude-plugin/marketplace.json", "LICENSE", "README.md", "plugins/instagram/.claude-plugin/plugin.json", "plugins/instagram/.mcp.json", "plugins/instagram/server/index.mjs", ...skill].sort(),
    );
    assert.ok(arquivos.every((a) => !/\.ts$|node_modules|package\.json|\.mcpb|\.skill$/.test(a)), "nada de código-fonte nem pacote");
  });

  it("marketplace.json, plugin.json e .mcp.json são JSON válido, com a versão do conector", () => {
    const saida = join(area, "saida");
    montarPlugin({ raiz, saida });
    const mk = lerJson(join(saida, ".claude-plugin/marketplace.json"));
    assert.equal(mk.name, "instagram-claude");
    assert.equal(mk.owner.name, "Thales Laray");
    assert.deepEqual(mk.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [["instagram", "./plugins/instagram"]]);
    assert.ok(!("version" in mk.plugins[0]), "a versão fica só no plugin.json (a doc avisa do conflito)");
    const pj = lerJson(join(saida, "plugins/instagram/.claude-plugin/plugin.json"));
    assert.equal(pj.name, "instagram");
    assert.equal(pj.version, "7.8.9");
    assert.equal(pj.author.name, "Thales Laray");
    assert.equal(pj.license, "MIT");
    assert.deepEqual(Object.keys(pj.userConfig), ["uploadcare_public_key", "webhook_url"]);
    for (const campo of Object.values(pj.userConfig) as Array<{ required: boolean; sensitive?: boolean }>) {
      assert.equal(campo.required, false);
      assert.notEqual(campo.sensitive, true, "o token não vai no userConfig, e estes dois não são segredo");
    }
    const mcp = lerJson(join(saida, "plugins/instagram/.mcp.json"));
    assert.deepEqual(mcp.mcpServers.instagram, {
      command: "node",
      args: ["${CLAUDE_PLUGIN_ROOT}/server/index.mjs"],
      env: { IG_INSTALACAO: "plugin", IG_UPLOADCARE_PUBLIC_KEY: "${user_config.uploadcare_public_key}", IG_WEBHOOK_URL: "${user_config.webhook_url}" },
    });
    assert.doesNotMatch(readFileSync(join(saida, "plugins/instagram/.mcp.json"), "utf8"), /IG_TOKEN|EAA/);
  });

  it("copia o servidor e a skill idênticos, e o LICENSE do repositório", () => {
    const saida = join(area, "saida");
    montarPlugin({ raiz, saida });
    assert.equal(readFileSync(join(saida, "plugins/instagram/server/index.mjs"), "utf8"), "// servidor compilado de mentira\n");
    for (const a of arquivosDaSkill(join(raiz, "skill"))) {
      assert.equal(readFileSync(join(saida, "plugins/instagram/skills/instagram-app-meta", a), "utf8"), readFileSync(join(raiz, "skill", a), "utf8"), a);
    }
    assert.equal(readFileSync(join(saida, "LICENSE"), "utf8"), readFileSync(join(raiz, "LICENSE"), "utf8"));
    const leia = readFileSync(join(saida, "README.md"), "utf8");
    for (const parte of ["/plugin marketplace add thaleslaray/instagram-claude-plugin", "/plugin install instagram@instagram-claude", "atualização automática", "claude mcp remove instagram -s user", "extensão"]) {
      assert.ok(leia.includes(parte), parte);
    }
  });

  it("sem LICENSE no repositório, a saída não leva LICENSE nem o campo license", () => {
    rmSync(join(raiz, "LICENSE"));
    const saida = join(area, "saida");
    const { arquivos } = montarPlugin({ raiz, saida });
    assert.ok(!arquivos.includes("LICENSE"));
    assert.ok(!("license" in lerJson(join(saida, "plugins/instagram/.claude-plugin/plugin.json"))));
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

  it("a versão do plugin acompanha o package.json do conector (o repositório de verdade)", () => {
    const pacote = lerJson(join(RAIZ, "mcp", "package.json"));
    assert.equal(pluginJson(pacote.version, true).version, pacote.version);
    // Toda variável de ambiente do .mcp.json que aponta para o userConfig aponta para um campo declarado.
    const declarados = Object.keys(pluginJson("1.0.0", false).userConfig);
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
