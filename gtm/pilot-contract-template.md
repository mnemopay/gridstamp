# GridStamp Design Partner / Pilot Agreement

**This is a plain-English working document, not final legal text. Both parties will sign a counsel-reviewed version before any money moves.**

**Date:** _________________
**Customer:** _________________ ("Customer")
**Vendor:** J&B Enterprise LLC, a Texas limited liability company, d/b/a GridStamp, with Jerry Omiagbo as authorized signatory ("GridStamp")
**Pilot ID:** _________________

---

## 1. What GridStamp provides

- The **GridStamp SDK** (npm `gridstamp`, currently v1.0.0) under a commercial pilot license for the duration of this agreement
- **Founder-led integration support** — Jerry Omiagbo personally implements the initial integration, up to 20 engineering hours included
- **Offline receipt verifier** — Customer runs this in their own environment; GridStamp has no access to Customer data
- **Priority support** during the pilot — same-day response to any blocker, max 24-hour response to anything non-blocking
- **Monthly progress report** — delivered on the 1st of each month, covering receipts generated, spoof attempts caught, issues resolved

## 2. What Customer provides

- **One integration point** — a single operator, fleet, lane, or game title willing to ship the SDK
- **A technical champion** — one engineer empowered to answer questions and ship fixes
- **Access to the test environment** — staging or sandbox where the SDK can run against real operations
- **Feedback, written weekly** — what's working, what's not, what's blocking

## 3. Success criteria

This pilot is considered successful if, and only if, at the end of the pilot period:

**Primary metric (one of):**
- ☐ **Insurance:** ≥ 60% of disputed-location claims resolved with GridStamp receipt evidence within 48 hours
- ☐ **Logistics:** ≥ 70% of contested proof-of-delivery events resolved with a receipt within 4 hours
- ☐ **Gaming:** Spoof-detection rate ≥ 85% against a curated spoof-testing set, false-positive rate ≤ 1%
- ☐ **Custom:** _________________________________________ (write in)

**Secondary metrics:**
- Receipt generation latency p99 ≤ 50ms
- Customer integration time ≤ 2 weeks
- Zero unplanned production incidents attributable to the SDK

**Both parties sign off on success criteria on day 1.** Changes after day 7 require both signatures.

## 4. Pricing

| Item | Amount |
|---|---|
| Pilot fee | **$_____/month** (default: $5,000) |
| Duration | **3 months** |
| Total committed | $_____ |
| Payment terms | Net 15, first month due at kickoff |
| Receipts included | Up to ______ /month; overage at $0.25/receipt |
| Overage cap | $2,500/month (GridStamp absorbs anything beyond) |

Pilot pricing is a ~50% discount on the production rate and does not renew at pilot rate. Production rate is $_____/month (to be agreed before pilot end).

## 5. Out clause

Either party may terminate this pilot at the end of any month with 7 days written notice. No penalty. Prepaid but unused months are refunded on a pro-rated basis.

## 6. Data & privacy

- **GridStamp never receives Customer receipts.** The SDK runs entirely in Customer infrastructure.
- **No telemetry enabled by default.** Optional anonymized error reporting can be turned on with written approval.
- **No Customer data is used to improve GridStamp** without a separate written data-use agreement.

## 7. IP

- GridStamp retains all IP in the SDK and its components.
- Customer retains all IP in Customer applications and Customer data (including receipts generated from Customer operations).
- Customer grants GridStamp the right to reference Customer's name as a pilot customer **only after written approval of the specific wording**.

## 8. Support level

- **Same business day** response to anything marked BLOCKER
- **Next business day** response to anything else
- **Weekly 30-minute sync** with Jerry Omiagbo for the duration of the pilot
- **Shared Slack or email channel** for async questions

## 9. Legal admissibility — honest disclosure

GridStamp receipts are designed to be **audit-grade and dispute-resolution-grade**. GridStamp does not currently claim that receipts are "court-admissible in all jurisdictions" — that is a determination Customer's counsel must make for Customer's jurisdiction. GridStamp will cooperate in good faith with any counsel review requested.

## 10. Signatures

**Customer:**
Name: _________________
Title: _________________
Date: _________________

**GridStamp:**
Jerry Omiagbo, Founder
Date: _________________
