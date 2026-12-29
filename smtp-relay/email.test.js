import test from "node:test";
import assert from "node:assert/strict";
import { createLeadSubject, firstEmailAddress, renderLeadEmail } from "./email.js";

test("renders the searched niche and escapes lead values in the template", () => {
  const html = renderLeadEmail(
    "<p>{{greeting}}</p><b>{{name}}</b><i>{{category}}</i><a href=\"{{website}}\">site</a>",
    {
      Name: "<Brightline>",
      Niche: "Dental & Care",
      Website: "javascript:alert(1)"
    }
  );

  assert.equal(
    html,
    "<p>Hello &lt;Brightline&gt;,</p><b>&lt;Brightline&gt;</b><i>Dental &amp; Care</i><a href=\"N/A\">site</a>"
  );
  assert.equal(createLeadSubject({ Name: "Brightline", Niche: "Dental Clinics" }), "Brightline - Dental Clinics");
});

test("uses only the first valid extracted email address", () => {
  assert.equal(firstEmailAddress("sales@example.org; hello@example.org"), "sales@example.org");
  assert.equal(firstEmailAddress("not-an-email"), "");
});
