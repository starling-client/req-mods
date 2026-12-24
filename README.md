# Starling Mods Request Form

Starling official mods request form source code

## Information

This site use Jekyll for frontend and [`forms.app`](https://forms.app) for backend

Live deployment: [req-mods](https://starling-client.github.io/req-mods)

## Local Development

Make sure you have Ruby with Bundler and Jekyll installed

```bash
bundle install
bundle exec jekyll serve
```

## Site checks

Structural checks (internal links/assets resolve, the forms.app embed ids
agree, `<noscript>` fallback present) run with plain Node — no dependencies:

```bash
node script/check-site.mjs   # fails with exit code 1 on any problem
node --test test/check-site.test.mjs
```

## License

Licensed under MIT, check [LICENSE](LICENSE)
