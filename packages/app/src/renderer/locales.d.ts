declare module "handler:locales" {
  import type { Messages } from "@handler/shared/i18n";
  const catalogs: Record<string, Messages>;
  export default catalogs;
}
