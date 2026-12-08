# Framelink Commercial Source License

Version 1.0

Licensor: BranchLabs LLC (support@framelink.ai), called "Licensor" below.
"Framelink" names Licensor's product and services.

## Scope

This distribution is MIT except for files carrying
`SPDX-License-Identifier: LicenseRef-Framelink-Commercial`; those per-file headers
define this license's scope. "Software" means that covered material, including
copies and modifications. Third-party material retains its own terms.

## Definitions

"You" means the person or organization exercising this license's permissions. An
organization answers for the people acting on its behalf.

A "Write" is one execution of the Software that changes a design document, however
many elements it changes.

The "Authorizing User" is the human who grants the Software access to a design
document through their own signed-in Figma account. That approval may cover later
executions. Every version of the Software must require that approval and attribute
each Write to that human.

A "Seat" is an active paid Framelink seat assigned to one named human.

A Write is "authorized" when its Authorizing User holds a Seat or has free
allowance remaining as the execution starts, and personally directs the work. They
may set a task for an agent or automation, including one that runs unattended, and
let it choose the edits. They may do so for an employer or client. They may not
let others supply editing instructions to run under their approval.

## Grant

Subject to this license, Licensor grants you worldwide, non-exclusive permission
to use, inspect, copy, modify, and redistribute the Software, including for
commercial work for employers and clients. Use includes making Writes, within the
limit below. Exercising these permissions means accepting this license. No
trademark rights are granted beyond truthful identification and rights available
under law.

## Limit of the grant: authorized Writes

Permission to run, copy, or adapt the Software to make a Write is conditioned on
that Write being authorized; any other Write is outside the grant. You also agree
to make only authorized Writes. There is no non-production, internal-business,
development, or testing exemption.

Each human has one free allowance per calendar month (UTC), without rollover,
across all of their accounts, devices, installations, forks, and releases. Its
size is the number of Writes built into the Licensor-published release their copy
is based on. Licensor may give a human more for a month, but never less than that
number. The allowance needs no signup, purchase, or separate agreement. A Seat
permits unlimited Writes for its assigned human.

The Software checks access before it starts an execution that could change a
document. An execution admitted under the free allowance uses one unit of it if
the plugin reports a change, including a partial one, or if it may have run and
its result was lost. A confirmed no-change result uses none, and neither do
retries or status requests for the same execution. The same instructions submitted
again are a new execution. Undo does not restore allowance.

An Authorizing User may rely on the Software's cached confirmation of their Seat
while a fresh check is unavailable. That ends when Framelink reports the Seat or
sign-in invalid, or when they learn the Seat has ended, been revoked, or been
reassigned.

## Enforcement and research

You must keep the Software's checks for approval, identity, Seats, and free
allowance effective. You must not evade or weaken them, falsify identities,
entitlements, or usage, or supply anyone with a tool, patch, or service designed
to enable unauthorized Writes, whether or not it contains any of the Software.

You may inspect and test the checks, simulate outcomes without making unauthorized
Writes, and publish findings and demonstrations that do not enable others to make
unauthorized Writes. None of this authorizes access to another person's systems or
data.

## Services and client work

Without separate written permission from Licensor, you must not offer third
parties a hosted or managed service that provides the Software's write
functionality, whether paid, free, bundled, or agent-mediated. Buying Seats alone
does not authorize such a service, and neither does having each customer install,
configure, or connect a copy or bring their own Seat.

You may use the Software to deliver design and code work to clients. A provider
may supply general-purpose computing, CI, or agent infrastructure on which a
customer deploys and controls the Software themselves. Using Framelink's hosted
services is permitted under their access terms.

## Redistribution and notices

Redistributed source or binaries must include this license and the notices for MIT
and third-party portions. Preserve commercial SPDX headers in source and the
covered-files manifest in built artifacts. Mark modified versions as unofficial.
Recipients receive permissions directly from Licensor. Redistribution transfers no
Seat. Part of the Software copied into another work, such as your own codebase,
remains under this license.

## Your work

Using the Software gives Licensor no ownership of your designs, inputs, code, or
what the Software produces for you. Licensor requires no fee or credit for them.

## Violations and cure

Your permissions end automatically when you violate this license. A violation of
"Enforcement and research" needs Licensor's written reinstatement, even if it is
your first.

For any other first violation, your permissions return automatically when you
correct it within 30 days of learning of it or of Licensor's written notice,
whichever comes first. An unintended first overage, including related Writes made
before you discovered it, is corrected when you stop making unauthorized Writes;
you may resume once a Seat or available allowance covers you. Reinstatement does
not authorize past Writes or waive any claim Licensor has for them. Any later
violation needs Licensor's written reinstatement. Termination does not affect
rights in your work or compliant recipients' licenses.

## Warranty and liability

To the extent the law permits, the Software comes without warranties, including
merchantability, fitness for a particular purpose, and noninfringement, and
Licensor is not liable for damages arising from the Software or this license.
Mandatory legal rights remain unaffected.
