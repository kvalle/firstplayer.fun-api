import { describe, expect, it } from "vitest";
import { createFakeMailer, createScalewayMailer, EmailError } from "../src/email.ts";

const message = { to: "player@example.com", subject: "Hei", text: "Tekst" };

describe("fake mailer", () => {
  it("keeps sent messages and never logs the recipient", async () => {
    const lines: Record<string, unknown>[] = [];
    const mailer = createFakeMailer((l) => lines.push(l));
    await mailer.send(message);
    expect(mailer.sent).toEqual([message]);
    expect(JSON.stringify(lines)).not.toContain("player@example.com");
  });
});

describe("Scaleway mailer", () => {
  function setup(status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ to: "player@example.com" }), { status });
    }) as typeof globalThis.fetch;
    const mailer = createScalewayMailer({
      from: "no-reply@firstplayer.fun",
      secretKey: "secret",
      projectId: "project",
      fetch,
    });
    return { mailer, calls };
  }

  it("posts the message to the Transactional Email API", async () => {
    const { mailer, calls } = setup();
    await mailer.send(message);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-Auth-Token"]).toBe("secret");
    expect(JSON.parse(init.body as string)).toEqual({
      from: { email: "no-reply@firstplayer.fun", name: "firstplayer.fun" },
      to: [{ email: "player@example.com" }],
      subject: "Hei",
      text: "Tekst",
      project_id: "project",
    });
  });

  it("throws on an error response, without the recipient in the message", async () => {
    const { mailer } = setup(400);
    const error = await mailer.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect((error as Error).message).toContain("400");
    expect((error as Error).message).not.toContain("player@example.com");
  });
});
