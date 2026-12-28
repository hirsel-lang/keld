import {openCodebase} from "../lib/codebase.js";
import {page} from "../lib/keld.js";
import {mount} from "./app.js";

const review = location.hash.startsWith("#review=") ? location.hash : null;
if (location.hash) history.replaceState(null, "", location.pathname);
page("Surface", async (root, keld) => mount(root, await openCodebase(keld), {review}));
