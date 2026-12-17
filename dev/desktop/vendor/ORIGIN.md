# Desktop packages

The desktop and the Hub's approved application class use the same assets library. The [frozen lock](../hirsel.lock) lists the versions and roots of all ten published packages. The [vendor set](desktop.hpkg-set) was exported using the native Hirsel CLI with the core libraries at b53e4c845faef132aa6991b64c4b641f5e4dcb58. Its SHA-256 is `ef650190629cdc02d010c39456d139130a2278cb9bc00dbc3679c8b944d30f39`.

The imported contents match the same revision’s `core/vendor` files byte for byte. See [LICENSE](LICENSE) and [LICENSE-HIRSEL](LICENSE-HIRSEL) for the MIT notices. This set contains assets, aws_sigv4, bitpack, h2, h3, http_wire, multipath, path_keys, quic and s3. To reproduce it with an existing library store, run

```sh
hirsel vendor dev/desktop --archive /path/to/desktop.hpkg-set --package-store "$STORE"
```

The operator imports the archive locally. The desktop serves only the application modules and generated SDK inventory. No package archive is a browser asset.
