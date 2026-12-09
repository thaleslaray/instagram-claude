// 0.10.2: o que liga `ig_previa` à escrita que vem depois.
//
// O conector nunca abre navegador: `ig_previa` sobe a página e devolve o endereço e um `previa_id`; o Claude a abre no navegador do app e
// depois chama a escrita com os mesmos dados e o `previa_id`. Aqui ficam (1) o que a prévia já fez e a escrita não precisa refazer (a imagem
// hospedada e conferida) e (2) a lista das prévias abertas, por id. Cada chamada leva o seu contexto num AsyncLocalStorage: quem sobe ou
// confere imagem (`imagem-do-cartao.ts`) consulta e preenche por ali, sem mudar a assinatura de nenhuma ferramenta.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import type { Pedidos } from "./confirmacao.ts";
import type { PaginaDePrevia } from "./previa-visual.ts";

/** O que a prévia já fez: as fotos do computador que subiram (com o SHA-256 do que subiu) e os endereços https já conferidos. */
export interface ColetaDaPrevia {
  enviadas: Map<string, { sha256: string; url: string }>;
  conferidas: Set<string>;
}

export interface EntradaDePrevia extends ColetaDaPrevia {
  id: string;
  /** A escrita a que esta prévia pertence (`ig_responder_dm`...): outra escrita não a usa. */
  ferramenta: string;
  pagina: PaginaDePrevia;
}

export interface ContextoDaPrevia {
  /** `previa`: a chamada é de `ig_previa` (preenche a coleta). `escrita`: a escrita com `previa_id` (só consulta). */
  modo: "previa" | "escrita";
  coleta: ColetaDaPrevia;
  /** Só em `escrita`: a prévia aberta, para o formulário fechá-la quando voltar. */
  entrada?: EntradaDePrevia;
}

export const daChamada = new AsyncLocalStorage<ContextoDaPrevia>();

export const novaColeta = (): ColetaDaPrevia => ({ enviadas: new Map(), conferidas: new Set() });

const abertas = new WeakMap<Pedidos, Map<string, EntradaDePrevia>>();

/** Guarda a prévia para a escrita achar pelo `previa_id`. Sai da lista quando a página fecha (formulário voltou ou 10 minutos). */
export function registrarPrevia(pedidos: Pedidos, ferramenta: string, pagina: PaginaDePrevia, coleta: ColetaDaPrevia): EntradaDePrevia {
  let mapa = abertas.get(pedidos);
  if (!mapa) abertas.set(pedidos, (mapa = new Map()));
  const entrada: EntradaDePrevia = { id: randomBytes(9).toString("base64url"), ferramenta, pagina, ...coleta };
  mapa.set(entrada.id, entrada);
  pagina.aoFechar(() => mapa!.delete(entrada.id));
  return entrada;
}

/** A prévia aberta com este id, ou `undefined` (não existe, já fechou ou é de outra escrita). */
export function acharPrevia(pedidos: Pedidos, id: string): EntradaDePrevia | undefined {
  return abertas.get(pedidos)?.get(id);
}
