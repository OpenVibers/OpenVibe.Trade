# A company page on a phone

The mobile rule is scoped to equity instrument pages and to viewports at most 640 CSS pixels wide. It is written into the company page itself (`views.companyPhoneStyles`, inline), not into `trade.css`, so the home page and every other page do not load it. The existing desktop markup, observation numbers and order, source times and wording are unchanged. The source and citation links have real, non-overlapping hit boxes, not enlarged invisible pseudo-elements. Citations keep their small visual label. Figures stay together; a unit or a freshness badge can move as a whole if needed. The sources table retains its stack layout with room inside its card.

## Local Chromium evidence

`CHROME_BIN=/path/to/chromium node test/company-phone-chrome.test.js`

The test mounts Trade's actual SSR, Trade CSS and pinned Shared styles with the shipped Paper and Vibe colors. Its four synthetic companies exercise a long name, missing source figures and price, negative values, and a company with no AI brief yet. It opens the detail folds and loads the real brief fragment. The progressive Shared/network bootstrap and external TradingView frame are blocked; this measures the site's own company content and native chart links, not third-party frame internals or a signed-in account.

The same 24 mounted geometries (390×844 and 360×640, both themes, all four cases; 1280×800 desktop controls) were read with the exact old stylesheet from 21dd0738 and with the new stylesheet. Before: the test failed 56 checks. After: all 24 cases passed.

| Phone measurement | Before | After |
| --- | ---: | ---: |
| Minimum observation unit size | 11.52px | 12.16px |
| Actual targets below 44×44 (660 across 16 cases) | 424 | 0 |
| Overlapping target rectangles | 0 | 0 |
| Horizontal page overflow | 0 | 0 |
| Source table inset inside its card | 1px | 9px |

The twelve present figures per non-missing case keep their exact displayed values, order and single-line digits; missing cases say there are no sourced figures and no price, and negative signs remain. At 1280 the unit size remains 11.52px, source inset remains 1px, and the desktop rule is unchanged.

## Before and after screenshots

These are unedited viewport PNGs from the local Chromium fixture, with no real company financial record or user account. Each link shows the same scenario, viewport and theme before/after.

| Width / theme / case | Before | After |
| --- | --- | --- |
| 390px / paper / long | [Before](company-phone/before/390-paper-long.png) | [After](company-phone/after/390-paper-long.png) |
| 390px / paper / missing | [Before](company-phone/before/390-paper-missing.png) | [After](company-phone/after/390-paper-missing.png) |
| 390px / paper / loss | [Before](company-phone/before/390-paper-loss.png) | [After](company-phone/after/390-paper-loss.png) |
| 390px / paper / nobrief | [Before](company-phone/before/390-paper-nobrief.png) | [After](company-phone/after/390-paper-nobrief.png) |
| 390px / paper / sources | [Before](company-phone/before/390-paper-sources.png) | [After](company-phone/after/390-paper-sources.png) |
| 390px / vibe / long | [Before](company-phone/before/390-vibe-long.png) | [After](company-phone/after/390-vibe-long.png) |
| 390px / vibe / missing | [Before](company-phone/before/390-vibe-missing.png) | [After](company-phone/after/390-vibe-missing.png) |
| 390px / vibe / loss | [Before](company-phone/before/390-vibe-loss.png) | [After](company-phone/after/390-vibe-loss.png) |
| 390px / vibe / nobrief | [Before](company-phone/before/390-vibe-nobrief.png) | [After](company-phone/after/390-vibe-nobrief.png) |
| 390px / vibe / sources | [Before](company-phone/before/390-vibe-sources.png) | [After](company-phone/after/390-vibe-sources.png) |
| 360px / paper / long | [Before](company-phone/before/360-paper-long.png) | [After](company-phone/after/360-paper-long.png) |
| 360px / paper / missing | [Before](company-phone/before/360-paper-missing.png) | [After](company-phone/after/360-paper-missing.png) |
| 360px / paper / loss | [Before](company-phone/before/360-paper-loss.png) | [After](company-phone/after/360-paper-loss.png) |
| 360px / paper / nobrief | [Before](company-phone/before/360-paper-nobrief.png) | [After](company-phone/after/360-paper-nobrief.png) |
| 360px / paper / sources | [Before](company-phone/before/360-paper-sources.png) | [After](company-phone/after/360-paper-sources.png) |
| 360px / vibe / long | [Before](company-phone/before/360-vibe-long.png) | [After](company-phone/after/360-vibe-long.png) |
| 360px / vibe / missing | [Before](company-phone/before/360-vibe-missing.png) | [After](company-phone/after/360-vibe-missing.png) |
| 360px / vibe / loss | [Before](company-phone/before/360-vibe-loss.png) | [After](company-phone/after/360-vibe-loss.png) |
| 360px / vibe / nobrief | [Before](company-phone/before/360-vibe-nobrief.png) | [After](company-phone/after/360-vibe-nobrief.png) |
| 360px / vibe / sources | [Before](company-phone/before/360-vibe-sources.png) | [After](company-phone/after/360-vibe-sources.png) |
