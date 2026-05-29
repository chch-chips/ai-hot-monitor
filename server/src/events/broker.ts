import type { Response } from "express";
import { readCollection, writeCollection } from "../storage/jsonStore";
import type { MonitorEvent } from "../types";

const clients = new Set<Response>();

export function addClient(res: Response) {
  clients.add(res);
  res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  return () => {
    clients.delete(res);
  };
}

export async function publishEvent(event: MonitorEvent) {
  const events = await readCollection("events");
  const next = [event, ...events].slice(0, 200);
  await writeCollection("events", next);

  for (const client of clients) {
    client.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
}
