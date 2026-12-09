// Gera a prévia visual de um cartão de DM com dados falsos e imagens de exemplo (nada de conta, token ou rede) e tira uma captura dela com o
// Chrome sem janela. Só para o dono ver como a prévia fica.
//
// Rodar: node scripts/previa-de-exemplo.ts <saida.png>

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { htmlDaPrevia, type PreviaVisual } from "../src/previa-visual.ts";
import { png } from "../test/png.ts";

const saida = resolve(process.argv[2] ?? "previa-cartao.png");
const pasta = mkdtempSync(join(tmpdir(), "ig-previa-exemplo-"));

const arquivos = [
  join(pasta, "curso.png"),
  join(pasta, "mentoria.png"),
  join(pasta, "aula.png"),
];
writeFileSync(arquivos[0]!, png(764, 400, [32, 90, 220], [150, 70, 220]));
writeFileSync(arquivos[1]!, png(764, 400, [20, 150, 110], [240, 200, 50]));
writeFileSync(arquivos[2]!, png(764, 400, [230, 90, 60], [250, 170, 90]));

const visual: PreviaVisual = {
  tipo: "cartao",
  conta: "@lojadaana",
  cliente: "Loja da Ana",
  para: "DM para @mariasilva",
  itens: [
    { titulo: "Curso de IA", subtitulo: "Turma de janeiro", imagem: { arquivo: arquivos[0]! }, botoes: [{ titulo: "Ver site", url: "https://google.com/curso" }] },
    { titulo: "Mentoria em grupo", subtitulo: "Vagas limitadas", imagem: { arquivo: arquivos[1]! }, link: "https://exemplo.com.br/mentoria", botoes: [{ titulo: "Quero entrar", url: "https://exemplo.com.br/mentoria/entrar" }] },
    { titulo: "Aula grátis", subtitulo: "Sábado às 10h", imagem: { arquivo: arquivos[2]! }, botoes: [{ titulo: "Garantir minha vaga", url: "https://exemplo.com.br/aula" }, { titulo: "Salvar lembrete", url: "https://exemplo.com.br/lembrete" }] },
  ],
};

// A captura é um arquivo solto: as fotos do computador vão embutidas na própria página.
const dataUri = (i: number): string => `data:image/png;base64,${readFileSync(arquivos[i]!).toString("base64")}`;
const html = htmlDaPrevia(visual, (i) => (visual.itens[i]?.imagem ? dataUri(i) : null)).replace("img-src 'self' https:", "img-src data:");
const arquivoHtml = join(pasta, "previa.html");
writeFileSync(arquivoHtml, html);

const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--screenshot=${saida}`, "--window-size=900,1100", pathToFileURL(arquivoHtml).href], { stdio: "ignore" });
console.log(saida);
