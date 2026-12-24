import { BrowserWindow, type ElectrobunRPCSchema } from "electrobun/main";
import type { TsumugiRPC } from "../rpc/schema";
import { mainWindowOptions } from "./window";

// rpc/ は electrobun を import できないので、契約が Electrobun の RPC の形に合うことはここで確かめる(型だけ)
type AssertRPCSchema<T extends ElectrobunRPCSchema> = T;
export type CheckedRPC = AssertRPCSchema<TsumugiRPC>;

new BrowserWindow(mainWindowOptions());
