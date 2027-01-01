import { withParticle } from "@handler/shared/i18n";

export type Josa = "을" | "은" | "이" | "으로";

export const josa = (text: string | number, particle: Josa): string => withParticle(text, particle);
