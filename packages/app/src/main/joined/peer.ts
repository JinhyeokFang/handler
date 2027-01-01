import type { EventEmitter } from "node:events";
import type { EventEnvelope, ResponseResult } from "@handler/shared";
import type { PlaceInfo } from "./state.js";

export interface PeerEvents {
  event: [EventEnvelope];
  close: [];
}

export interface Peer extends Pick<EventEmitter<PeerEvents>, "on" | "off"> {
  request(method: string, params?: Record<string, unknown>): Promise<ResponseResult>;
  notify(method: string, params: Record<string, unknown>): void;
  close(): void;
}

export interface FarPlace {
  readonly info: PlaceInfo;
  open(): Promise<Peer>;
}

export interface FarPlacesEvents {
  changed: [];
}

export interface FarPlaces extends Pick<EventEmitter<FarPlacesEvents>, "on" | "off"> {
  list(): FarPlace[];
}
