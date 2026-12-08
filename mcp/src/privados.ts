// IDs de comentários que já receberam resposta no privado (a Meta só permite UMA por comentário, spec 4.3).
// Fica em ~/Library/Application Support/instagram-mcp/privados.json. O ID só é gravado depois do sucesso.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { pastaDeDados } from "./config.ts";
import { dirname, join } from "node:path";

export const CAMINHO_PRIVADOS_PADRAO = join(pastaDeDados(), "privados.json");

async function ler(caminho: string): Promise<Record<string, string>> {
  let texto: string;
  try {
    texto = await readFile(caminho, "utf8");
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Não consegui ler ${caminho}: ${erro instanceof Error ? erro.message : String(erro)}`);
  }
  try {
    const json: unknown = JSON.parse(texto);
    if (typeof json === "object" && json !== null && !Array.isArray(json)) return json as Record<string, string>;
  } catch {
    // cai no erro abaixo
  }
  // Ignorar um arquivo estragado deixaria repetir uma resposta privada: melhor parar e avisar.
  throw new Error(`O arquivo ${caminho} está ilegível. Conserte ou apague-o antes de responder no privado.`);
}

export async function jaRespondidoNoPrivado(caminho: string, comentarioId: string): Promise<boolean> {
  return Object.hasOwn(await ler(caminho), comentarioId);
}

/**
 * 0.9.0: quem comentou, como chave do mesmo arquivo (`pessoa:u:fulano`, o @ em minúsculas; sem @, `pessoa:i:<id>`). Serve para a
 * autorização mandar UMA DM por pessoa, também a quem já recebeu uma resposta no privado antes (por aqui, no lote ou numa
 * autorização anterior). Não colide com um id de comentário (ids de comentário não têm `:` nessa forma).
 */
export function chaveDaPessoa(autor: { username?: string | null | undefined; id?: string | null | undefined }): string | null {
  if (typeof autor.username === "string" && autor.username !== "") return `pessoa:u:${autor.username.toLowerCase()}`;
  if (typeof autor.id === "string" && autor.id !== "") return `pessoa:i:${autor.id}`;
  return null;
}

/** Esta pessoa (`chaveDaPessoa`) já recebeu uma resposta no privado? */
export async function pessoaJaRespondidaNoPrivado(caminho: string, chave: string): Promise<boolean> {
  return Object.hasOwn(await ler(caminho), chave);
}

export async function gravarRespondidoNoPrivado(caminho: string, comentarioId: string, quando: Date = new Date(), pessoa?: string | null): Promise<void> {
  const atuais = await ler(caminho);
  atuais[comentarioId] = quando.toISOString();
  if (pessoa) atuais[pessoa] = quando.toISOString();
  await mkdir(dirname(caminho), { recursive: true, mode: 0o700 });
  const temporario = `${caminho}.tmp`;
  await writeFile(temporario, `${JSON.stringify(atuais, null, 2)}\n`, { mode: 0o600 });
  await rename(temporario, caminho);
}
