import test from "node:test";
import assert from "node:assert/strict";
import { siteOf } from "../src/apply/intake.js";

test("the site of a host follows the public suffix list", () => {
  for (const [host, site] of [
    ["www.linkedin.com", "linkedin.com"],
    ["sg.linkedin.com", "linkedin.com"],
    ["sg.jobstreet.com", "jobstreet.com"],
    ["careers.example.com.sg", "example.com.sg"],
    ["jobs.example.co.uk", "example.co.uk"],
    ["hr.example.org.hk", "example.org.hk"],
    ["acme.wd3.myworkdayjobs.com", "myworkdayjobs.com"],
    ["jobs.lever.co", "lever.co"],
    ["WWW.ZHIPIN.COM.", "zhipin.com"],
  ])
    assert.equal(siteOf(host), site, host);
});

test("tenants of a shared host are one site, and an IP address is its own", () => {
  assert.equal(siteOf("acme.github.io"), "github.io");
  assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
  assert.notEqual(siteOf("10.0.0.1"), siteOf("192.168.0.1"));
  assert.equal(siteOf("localhost"), "localhost");
});

test("a label a strict check would reject still belongs to its site", () => {
  assert.equal(siteOf("x-.acme.com"), "acme.com");
});
