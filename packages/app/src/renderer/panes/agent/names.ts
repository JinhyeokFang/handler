import { setHome } from "@handler/shared/talk/home";
import { homeFolder } from "../../home.js";

setHome(homeFolder());

export * from "@handler/shared/talk/names";
