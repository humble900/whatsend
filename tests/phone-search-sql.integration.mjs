import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/db/index.ts";
import {
  tenants,
  whatsappInstances,
  contacts,
  messages,
} from "../src/db/schema.ts";
import { contactPage, contactQuerySchema } from "../src/lib/contact-query.ts";
import { listInbox, inboxFilterSchema } from "../src/lib/inbox-service.ts";

class RollbackSentinel extends Error {
  constructor() {
    super("INTENTIONAL_TEST_ROLLBACK");
  }
}

async function run() {
  try {
    await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({ name: `PhoneSearchTest-${randomUUID().slice(0, 8)}` })
        .returning({ id: tenants.id });

      const [instance] = await tx
        .insert(whatsappInstances)
        .values({
          tenantId: tenant.id,
          name: "SearchLine",
          evolutionInstanceId: `evo-${randomUUID().slice(0, 8)}`,
          evolutionServerUrl: "http://127.0.0.1:8080",
          phoneNumber: "15550000000",
          status: "connected",
        })
        .returning({ id: whatsappInstances.id });

      await tx.insert(contacts).values([
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          remoteJid: "14155551234@s.whatsapp.net",
          pushName: "Alice US",
        },
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          remoteJid: "12125559999@s.whatsapp.net",
          pushName: "Bob NY",
        },
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          remoteJid: "2348012345678@s.whatsapp.net",
          pushName: "Chidi NG",
        },
      ]);

      const now = new Date();
      await tx.insert(messages).values([
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          remoteJid: "14155551234@s.whatsapp.net",
          isFromMe: false,
          messageText: "Hi from Alice",
          createdAt: now,
        },
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          remoteJid: "12125559999@s.whatsapp.net",
          isFromMe: false,
          messageText: "Hi from Bob",
          createdAt: new Date(now.getTime() - 1000),
        },
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          remoteJid: "2348012345678@s.whatsapp.net",
          isFromMe: false,
          messageText: "Hi from Chidi",
          createdAt: new Date(now.getTime() + 1000),
        },
      ]);

      // Contacts: "+1" returns only +1 prefix numbers; "+1415" narrows to Alice
      const cPlus1 = await contactPage(tenant.id, contactQuerySchema.parse({ q: "+1" }), tx);
      assert.deepEqual(
        cPlus1.contacts.map((c) => c.remoteJid).sort(),
        ["12125559999@s.whatsapp.net", "14155551234@s.whatsapp.net"],
      );

      const cPlus1415 = await contactPage(tenant.id, contactQuerySchema.parse({ q: "+1 (415)" }), tx);
      assert.deepEqual(
        cPlus1415.contacts.map((c) => c.remoteJid),
        ["14155551234@s.whatsapp.net"],
      );

      // Text query must NOT match @s.whatsapp.net
      const cWhatsapp = await contactPage(tenant.id, contactQuerySchema.parse({ q: "whatsapp" }), tx);
      assert.equal(cWhatsapp.contacts.length, 0);

      // Unprefixed digit query ranks prefix matches before middle-of-number matches
      const cDigit1 = await contactPage(tenant.id, contactQuerySchema.parse({ q: "1" }), tx);
      assert.equal(cDigit1.contacts.length, 3);
      assert.equal(cDigit1.contacts[2].remoteJid, "2348012345678@s.whatsapp.net");

      // Inbox: "+1" excludes Chidi even though his message is newest and his phone contains '1'
      const inboxPlus1 = await listInbox(tenant.id, inboxFilterSchema.parse({ q: "+1" }), tx);
      assert.deepEqual(
        inboxPlus1.conversations.map((c) => c.phone),
        ["14155551234", "12125559999"],
      );

      const inboxPlus12 = await listInbox(tenant.id, inboxFilterSchema.parse({ q: "+1212" }), tx);
      assert.deepEqual(
        inboxPlus12.conversations.map((c) => c.phone),
        ["12125559999"],
      );

      throw new RollbackSentinel();
    });
  } catch (err) {
    if (err instanceof RollbackSentinel) {
      console.log("phone-search-sql.integration.mjs: all assertions passed (rolled back cleanly)");
      return;
    }
    throw err;
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
