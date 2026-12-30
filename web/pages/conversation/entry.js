import {page} from "../lib/keld.js";
import {mount} from "./app.js";

page("Conversation", async (root, keld) => mount(root, {open: app => keld.open(app), project: await keld.has("codebase")}));
