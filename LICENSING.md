# Licensing

**In short:** Read, use, modify and share the commercially licensed code freely,
including for client work. Writing to Figma documents is free up to a monthly
allowance per person; beyond it, each person who grants an agent access to a
document needs a paid Framelink seat. Forks and copies follow the same rules. Keep
the metering intact. Offering hosted or managed write access requires BranchLabs'
written permission. Framelink claims no ownership of what you produce and requires
no fee or credit for it. This summary isn't the license; the
[license](licensing/LICENSE-Framelink-Commercial.md) governs.

Framelink ships one npm package. [LICENSE](LICENSE) supplies the default MIT
license. The operative scope of the proposed [commercial source license](licensing/LICENSE-Framelink-Commercial.md)
is the per-file `LicenseRef-Framelink-Commercial` SPDX header. Third-party notices
retain their effect.

The write path lives in two commercial roots, `src/commercial/` and `plugin/`, plus
a few write-path scripts under `scripts/`. Every source file there carries the
commercial header. One exception: the generated reference
`plugin/docs/authoring/flcm.md` is marked `<!-- SPDX-License-Identifier: MIT -->`
so public docs stay public. Read functionality and the shared read transform
(`core/`) stay MIT.

Each published release sets the minimum monthly allowance in code, and Framelink
may give a person more. The license says what counts as a write. Price and billing
are set at checkout, not in the repo.

## Finding covered files

A covered source file opens with this header:

```ts
/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
```

The identifier is a custom SPDX reference, not an SPDX-listed license. To list
covered source:

```sh
rg -l '^\s*\*?\s*SPDX-License-Identifier: LicenseRef-Framelink-Commercial\s*$' src core plugin scripts
```

Bundles can't show per-file scope, so `dist/` and `dist/figma-plugin/` each carry
`licensing/COMMERCIAL-FILES.txt`: the sorted source paths carrying the commercial
header. A bundle's licensing banner does not relicense the MIT components inside it.
