// Durable Object `Fila`: guarda os eventos e entrega por `/pull`. Uma instância só (`principal`), escolhida pelo Worker.

import { LIMITE_MAXIMO, LIMITE_PADRAO, Repositorio } from "./repositorio.ts";
import type { EstadoDoObjeto, NovoEvento } from "./tipos.ts";

export class Fila {
  readonly #repo: Repositorio;

  constructor(estado: EstadoDoObjeto, _env?: unknown) {
    this.#repo = new Repositorio(estado.storage.sql);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/inserir" && req.method === "POST") {
      const eventos = (await req.json()) as NovoEvento[];
      return Response.json({ novos: this.#repo.inserir(eventos, Date.now()) });
    }

    if (url.pathname === "/pull" && req.method === "GET") {
      const depois = Math.max(0, Math.trunc(Number(url.searchParams.get("after") ?? 0)) || 0);
      const pedido = Math.trunc(Number(url.searchParams.get("limite") ?? LIMITE_PADRAO));
      const limite = Math.min(LIMITE_MAXIMO, Math.max(1, Number.isFinite(pedido) && pedido > 0 ? pedido : LIMITE_PADRAO));
      const { eventos, temMais } = this.#repo.ler(depois, limite);
      return Response.json({ eventos, cursor: eventos.length > 0 ? eventos[eventos.length - 1]!.id : depois, tem_mais: temMais });
    }

    return new Response("nao encontrado", { status: 404 });
  }
}
