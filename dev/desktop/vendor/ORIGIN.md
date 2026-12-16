# Desktop packages

The desktop and the Hub's approved application class use the same assets library. The [frozen lock](../hirsel.lock) lists the versions and roots of all eight published packages. The [vendor set](desktop.hpkg-set) was exported using the installed Hirsel CLI at b3776975ccf92eeb9c38cb1b02b832883d261926. Its SHA-256 is `60ea8c4ce600856c54e082dc5f4c8af289c58e81d34244cc35dbfc94bf9e15e7`.

The imported contents match the same release's `core/vendor` files byte for byte. See [LICENSE](LICENSE) and [LICENSE-HIRSEL](LICENSE-HIRSEL) for the MIT notices. This set contains assets, aws_sigv4, bitpack, h2, h3, http_wire, quic and s3. To reproduce it with an existing library store, run

```sh
hirsel vendor dev/desktop --archive /path/to/desktop.hpkg-set --package-store "$STORE"
```

The operator imports the archive locally. The desktop serves only the application modules and generated SDK inventory. No package archive is a browser asset.
