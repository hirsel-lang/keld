import {connect} from "./bindings/wire.js";
import {Accounts} from "./accounts.js";

// The credential stays in this closure and the Wire's memory storage.
export async function mount(root, profile, sdk) {
  const {url, token} = profile.accounts;
  const app = new Accounts(root, profile, () => connect(sdk.accounts, "main", url, token));
  await app.open();
  return {unmount: () => app.close()};
}
