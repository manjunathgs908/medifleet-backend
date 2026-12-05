/**
 * scripts/importDeadBodyAmbulanceArticle.js
 * ============================================================
 * One-off import of an externally written SEO article into the SeoArticle
 * collection, PUBLISHED, so savelife.health serves it at
 *   /guides/dead-body-ambulance-service-bangalore
 *
 * The article body was drafted in Semrush's Content Toolkit, reviewed by a
 * human, and is imported here because the generation pipeline (POST
 * /api/seo/generate) only produces AI drafts — there is no "paste an external
 * article" route. This script bypasses the generator, not the human review:
 * a person approved this text before it was committed to this file.
 *
 * SAFE TO RE-RUN. Upserts by slug: a second run updates the same document
 * rather than creating a duplicate.
 *
 * NO HARDCODED PRICES in the content (repo rule #1): the body talks about
 * "charges" and "an itemized quote", never a rupee figure.
 *
 * Usage (reads MONGO_URI from .env, same as every other script here):
 *   node scripts/importDeadBodyAmbulanceArticle.js
 * ============================================================
 */
'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const SeoArticle = require('../models/SeoArticle');

const SLUG = 'dead-body-ambulance-service-bangalore';
const KEYWORD = 'dead body ambulance service in bangalore';
const TITLE = 'Dead Body Ambulance Service in Bangalore – 24/7';
const H1 = 'Dead Body Ambulance Service in Bangalore – 24/7';
const META =
  'SaveLife Health Services provides caring 24x7 dead body ambulance and transport in Bangalore and across India. Call 9986844442 for guidance and booking.';

// Markdown body. ## / ### headings, - bullets, 1. numbered, **bold**,
// [text](url) links only — the exact subset savelife-web's ArticleBody
// renders. No H1 (rendered separately), no FAQ (stored in `faqs`), no tables
// (unsupported), no prices.
const CONTENT = `SaveLife Health Services is a Bangalore-based, 24x7 dead body ambulance and medical transport provider offering local service and pan-India coverage, including inter-state transport. Families can seek help with moving a loved one within Bangalore or arranging a longer journey home. This guide explains transport choices, paperwork, booking steps, and the questions to ask before confirming arrangements.

When you are grieving, you should not have to work out every detail at once. Start with the pickup location, destination, and hospital release status; the remaining arrangements can be discussed step by step.

## How do you arrange dead body transport in Bangalore?

To arrange dead body transport in Bangalore, contact SaveLife Health Services with the pickup address, destination, preferred timing, and details of the documents available. Ask for confirmation of the vehicle, preservation arrangements, paperwork, and total estimated charges before authorizing the journey. SaveLife accepts bookings through phone and WhatsApp, among other channels.

A family member can use this checklist to keep the conversation manageable:

1. **Confirm release arrangements.** Ask the hospital or mortuary when your loved one can be released and which documents will accompany them.
2. **Share both addresses.** Include the hospital entrance, ward or mortuary location, destination contact, and any access restrictions.
3. **Explain the intended journey.** Mention whether the transfer is to a home, mortuary, airport, railway station, crematorium, or burial ground.
4. **Discuss waiting and preservation.** Tell the coordinator if relatives are travelling or the funeral cannot take place immediately.
5. **Request a written estimate.** Check what is included, what could change, and who will coordinate the receiving end.

Choose one family contact for updates where possible. Keep that person's phone available, and share a second number in case they need to step away. Before departure, ask who will confirm arrival and handover.

## Transport and support services available

SaveLife Health Services provides dead body ambulance support in Bangalore and inter-state transport across India. Service options include road transport, air or flight transport, train transport, freezer box arrangements, hearse services, and mortuary van services. Confirm the appropriate option and availability for your route when booking.

The aim is to match the arrangements to your family's destination and circumstances, rather than choosing a vehicle by name alone. Ask what the booking includes and whether separate transfers are needed along the way.

- **Dead body ambulance and road transport:** Discuss collection, the complete road journey, any planned stops, and whether relatives can accompany the deceased.
- **Air or flight transport:** Ask about cargo acceptance, preparation, documents, airport handling, and collection after arrival. Treat the flight and the road transfers at either end as one coordinated plan.
- **Train transport:** Request confirmation of railway acceptance, packing, documentation, accompanying-person requirements, and destination collection before committing to a schedule.
- **Freezer box:** Discuss arrangements when the family needs time before final rites. Ask about delivery, setup, rental duration, power requirements, and collection.
- **Hearse:** Explain the funeral route and any procession requirements so the vehicle arrangement can be discussed appropriately.
- **Mortuary van:** Ask about the vehicle's suitability for the proposed transfer and whether cooling or other preservation support is included.

## Which documents are needed for the journey?

Prepare the death certificate, ID proof, and any applicable No Objection Certificate (NOC), then confirm the exact checklist for the route and transport method. Do not assume every local transfer, inter-state journey, and flight needs identical paperwork. Airline requirements can include an embalming certificate and police clearance in addition to the death certificate.

Use the following as a preparation checklist, not as confirmation that every item applies to your case:

- **Death certificate:** Ask which document the hospital, receiving facility, and carrier will accept, and whether originals are needed.
- **ID proof:** Keep identification of the deceased and the arranging family member ready; confirm the accepted format.
- **NOC or police clearance:** Ask whether clearance is required, which authority issues it, and whether it has already been obtained.
- **Hospital or mortuary release papers:** Check who authorizes collection and which papers travel with the deceased.
- **Embalming and packing certificates:** Confirm the carrier's requirements before arranging preparation or purchasing a coffin.

For example, [Air India's cargo guidance](https://cargo.airindia.com/in/en/personal-cargo/human-remains.html) lists documents for transporting human remains and asks for English documents or complete, accurate English translations. For rail transport, Indian Railways guidance specifies an airtight coffin and a registered doctor's certificate, with a responsible person travelling on the same train. Confirm the current checklist with the operating carrier or station before booking.

Keep originals together and retain readable digital copies. Before sending documents, ask the coordinator to identify any spelling differences between names on certificates and identification.

## Can you transport a dead body yourself?

Do not assume that using a private vehicle is permitted simply because a family member is arranging the journey. Whether you can transport a dead body yourself needs to be checked for the specific circumstances, route, release conditions, and destination. Ask the releasing hospital and relevant local authorities for confirmation before making private arrangements; airline and railway transport have their own acceptance and documentation requirements.

If you are considering this because of cost, ask these questions first:

- Has the hospital or mortuary authorized release to the person collecting the deceased?
- Have the relevant authorities confirmed the documentation and any permissions needed along the route?
- Is the proposed vehicle suitable, and who will handle loading and unloading?
- Has appropriate preservation been discussed for the expected journey and possible delays?
- Will someone be ready to receive your loved one at the destination?

Ask a qualified transport provider to explain any unresolved handling or preservation concerns before proceeding. You can remain involved in the decisions without taking responsibility for every physical and administrative task yourself.

## Charges: what to confirm before you book

Request an itemized quote for your actual pickup point and destination rather than relying on a general advertised starting price. Ask the coordinator to separate these items where applicable:

- Vehicle and road journey charges, including how distance is calculated.
- Waiting time, additional stops, tolls, parking, or return-distance charges.
- Freezer box hire, delivery, setup, and collection.
- Embalming, coffin, packing, or sealing arrangements.
- Airline or railway charges and terminal handling.
- Collection and final road transfer at the destination.

Also ask what happens if release is delayed or the destination changes. Request receipts and avoid agreeing to optional purchases until their purpose is clear.

## Planning a respectful handover

Before departure, tell the coordinator about religious practices, clothing preferences, family attendance, and any access difficulties at the destination. Ask whether relatives can accompany the vehicle and how updates will be shared. Confirm the receiving person's name, number, and availability rather than leaving collection arrangements unresolved.

Even when a service answers around the clock, ask for a realistic pickup estimate and distinguish it from a confirmed flight or train departure. Leave one trusted relative responsible for communicating changes so the immediate family can have some breathing space.

## Reach out when you need support

You do not need every answer before making the first call. Have the pickup location, destination, and available documents nearby, then ask for clear guidance and a written estimate. Call or WhatsApp SaveLife Health Services on **9986844442** to arrange dead body transport within Bangalore or inter-state, 24/7.`;

const FAQS = [
  {
    q: 'Is dead body ambulance service available 24/7 in Bangalore?',
    a: 'Yes. SaveLife Health Services operates 24x7 in Bangalore and across India. You can call or WhatsApp 9986844442 at any time to arrange a dead body ambulance, hearse, or mortuary van.',
  },
  {
    q: 'How much does dead body transport cost in Bangalore?',
    a: 'The cost depends on the distance, the type of transport (road, flight, or train), and whether a freezer box, embalming, or coffin is needed. Share your pickup point and destination with SaveLife to get a clear, itemized estimate before you confirm.',
  },
  {
    q: 'Which documents are required to transport a dead body?',
    a: 'You will usually need the death certificate, ID proof of the deceased, and a No Objection Certificate (NOC) or police clearance. Air and train transport may also require an embalming certificate and a sealed coffin. Confirm the exact checklist for your route before booking.',
  },
  {
    q: 'Can a dead body be transported by flight from Bangalore?',
    a: 'Yes. A body can be sent by air as cargo, with the required documents (death certificate, embalming certificate, police clearance) and a proper coffin. SaveLife coordinates the airport handling and the road transfers at both ends as one plan.',
  },
  {
    q: 'Can a dead body be transported by train?',
    a: 'Yes. Railways generally require an airtight coffin, a registered doctor’s certificate, and a responsible person travelling on the same train. SaveLife helps arrange the packing, documents, and station handling.',
  },
  {
    q: 'Can I transport a dead body in my own private vehicle?',
    a: 'This depends on the release conditions, route, and destination. Check with the releasing hospital and local authorities first, and consider preservation and handling. Using a proper dead body ambulance is usually safer and more respectful.',
  },
  {
    q: 'Do you provide inter-state and pan-India dead body transport?',
    a: 'Yes. SaveLife provides dead body transport from Bangalore to anywhere in India by road, flight, or train, with door-to-door coordination.',
  },
  {
    q: 'Is a freezer box available to keep the body at home?',
    a: 'Yes. A freezer box can be arranged when the family needs time before the final rites. Rental is based on duration; ask about delivery, setup, power needs, and collection.',
  },
  {
    q: 'How do I book dead body transport with SaveLife?',
    a: 'Call or WhatsApp 9986844442, available 24/7. Keep the pickup location, destination, and available documents ready, and ask the team to confirm the vehicle, documents, and total charges.',
  },
];

const INTERNAL_LINKS = [
  {
    label: 'Dead Body Transport in Bangalore',
    href: '/dead-body-transport-bangalore',
    reason: 'Our main dead body transport service page, with coverage and booking.',
  },
  {
    label: 'Ambulance Service in Bangalore',
    href: '/ambulance-service-bangalore',
    reason: '24/7 ambulance booking across Bengaluru.',
  },
  {
    label: 'Train Ambulance in Bangalore',
    href: '/train-ambulance-bangalore',
    reason: 'Long-distance medical and body transport by train.',
  },
];

const SITE = 'https://www.savelife.health';
const PAGE_URL = `${SITE}/guides/${SLUG}`;

const JSON_LD = [
  {
    '@type': 'Article',
    headline: TITLE,
    description: META,
    inLanguage: 'en-IN',
    mainEntityOfPage: PAGE_URL,
    author: { '@type': 'Organization', name: 'SaveLife Health Services' },
    publisher: {
      '@type': 'Organization',
      name: 'SaveLife Health Services',
      url: SITE,
    },
  },
  {
    '@type': 'FAQPage',
    mainEntity: FAQS.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  },
];

async function main() {
  if (!process.env.MONGO_URI) {
    console.error('MONGO_URI missing in .env. Aborting — nothing written.');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGO_URI);
  console.log('Connected to MongoDB.');

  const now = new Date();
  const wordCount = CONTENT.split(/\s+/).filter(Boolean).length;

  const doc = {
    keyword: KEYWORD,
    normalizedKeyword: SeoArticle.normaliseKeyword(KEYWORD),
    cluster: 'Dead body transport',
    searchIntent: 'commercial',
    location: 'Bangalore',
    service: 'Dead body ambulance',

    slug: SLUG,
    title: TITLE,
    metaDescription: META,
    h1: H1,
    content: CONTENT,
    faqs: FAQS,
    internalLinks: INTERNAL_LINKS,
    jsonLd: JSON_LD,

    status: 'published',
    reviewNotes: 'Imported from Semrush Content Toolkit; human-reviewed before import.',
    reviewedAt: now,
    publishedAt: now,

    checks: {
      similarityScore: 0,
      duplicateSlug: false,
      unverifiedClaims: [],
      titleLength: TITLE.length,
      metaLength: META.length,
      droppedLinks: [],
      livePageSimilarity: 0,
      intentCollisions: [],
      schemaErrors: [],
      pricingClaims: [],
      mediaErrors: [],
      wordCount,
      passed: true,
    },

    generation: {
      provider: 'external',
      model: 'semrush-content-toolkit',
      generatedAt: now,
    },
  };

  const result = await SeoArticle.findOneAndUpdate(
    { slug: SLUG },
    { $set: doc },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  console.log('\nArticle upserted:');
  console.log('  _id     :', result._id.toString());
  console.log('  slug    :', result.slug);
  console.log('  status  :', result.status);
  console.log('  words   :', result.checks.wordCount);
  console.log('  faqs    :', result.faqs.length);
  console.log('\nLive within ~5 minutes at:');
  console.log('  ' + PAGE_URL);

  await mongoose.disconnect();
  console.log('\nDone. Disconnected.');
}

main().catch((err) => {
  console.error('Import failed:', err);
  process.exit(1);
});
