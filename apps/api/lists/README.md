# The long lists of schools

`primary-schools.json.gz` and `secondary-schools.json.gz` are what `pnpm schools:seed` adds
after the shorter lists in `src/schools/seed/`. `make-grid3-lists.mjs` makes both; its first
lines say how to run it. What it changes, and why, is in `docs/adr/0057`.

**Licence:** these two files are not under HeyNaija's AGPL. They are made from "Nigeria -
Schools" by [GRID3](https://data.humdata.org/dataset/nigeria-education-facilities) (eHealth
Africa and Proxy Logics, 2020), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and keep that licence. To use them,
credit GRID3 and say that the list was changed.
