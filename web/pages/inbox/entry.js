import {openCodebase} from "../lib/codebase.js";
import {page} from "../lib/keld.js";
import {mount} from "./app.js";

page("Inbox", async (root, keld) => mount(root, await openCodebase(keld)));
