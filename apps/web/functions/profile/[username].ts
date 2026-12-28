import { profilePage } from "../_lib/profilePage";
import type { PagesContext } from "../_lib/seo";
export const onRequestGet = (ctx: PagesContext) => profilePage(ctx);
