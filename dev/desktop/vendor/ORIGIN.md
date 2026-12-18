# Desktop packages

The desktop and the Hub's approved application class use the same assets library. The [OS lock](../../../hirsel.lock) includes the Desktop asset dependency. The [vendor set](desktop.hpkg-set) was exported using the native Hirsel CLI with the core libraries at e6744bd0295b07a58fd2e16add30988e0b7c2e75. Its SHA-256 is `10fb03b34bbe242d528e9a271544c0318163ce82b927a8b2ce77fe0ec94b08a1`.

See [LICENSE](LICENSE) and [LICENSE-HIRSEL](LICENSE-HIRSEL) for the MIT notices. This set contains assets, aws_sigv4, bitpack, h2, h3, http_wire, multipath, path_keys, quic and s3. The standalone Desktop workspace in OS revision `661ad82` uses this export command

```sh
hirsel vendor dev/desktop --archive /path/to/desktop.hpkg-set --package-store "$STORE"
```

The operator imports the archive locally. The desktop serves only the application modules and generated SDK inventory. No package archive is a browser asset.
