import {page} from "../lib/keld.js";
import {Accounts} from "./accounts.js";

page("Accounts", async (root, keld) => {
  const app = new Accounts(root, {name: keld.name, owner: keld.opens("accounts", "main/configure")}, () => keld.open("accounts"));
  await app.open();
  return {unmount: () => app.close()};
});
