# Keld’s window

[`ui/window`](window) is Keld's own window: the sidebar and a chat beside the Plant diary. It shows [sample data](window/sample.hirsel) and isn't connected to a Hub yet. [`ui/lit`](lit) holds the parts it is made of. They use Hirsel UI, know nothing about Keld and take one colour from each app.

Run these from the root of the repository, with Hirsel `6648f38cd6e` or newer. Keld’s own pinned Hirsel is too old for Hirsel UI.

On Linux, with Wayland and Vulkan. It reads its fonts and pictures from the source, so start it in its own folder.

```sh
mkdir -p out/ui && cd ui/window/linux
hirsel build -o ../../../out/ui/keld-window && ../../../out/ui/keld-window
```

As a web page, from the same view code. Browsers only run it over HTTPS or from localhost.

```sh
rm -rf out/window-web
hirsel sdk ts ui/window/web --target wasm32-unknown-unknown -o out/window-web/sdk
hirsel assets export ui/window/web --from platform --output out/window-web/host
cp -r ui/window/web/index.html ui/window/pictures ui/lit/fonts out/window-web/
python3 -m http.server -b 127.0.0.1 -d out/window-web 8080
```

To see a change without opening a window, [`ui/window/picture`](window/picture/main.hirsel) clicks, types and saves pictures in `out/ui`. Its first lines list the steps.

```sh
mkdir -p out/ui && cd ui/window/picture
hirsel run -- "shot day" "click Dark" "shot night"
```
