// Body of each email Kratos's courier hands to our API to send (docs/adr/0035),
// with courier.delivery_strategy http. Kratos has already made the code and
// rendered the email from courier-templates; the API counts it against the limits
// for its address, queues it and sends it (apps/api/src/email/sign-in-mail.ts).
//
// expires_in_minutes: how long the code lasts, so the API drops an email still
// waiting after that. visitor: the address nginx put in X-Real-IP on the request
// that asked for the email, which Kratos keeps because X-Real-Ip is in
// clients.web_hook.header_allowlist. Both are null when Kratos has none, for
// example on an email no visitor asked for.
function(ctx)
  local data = if std.objectHas(ctx, 'template_data') && std.isObject(ctx.template_data) then ctx.template_data else {};
  local headers = if std.objectHas(ctx, 'request_headers') && std.isObject(ctx.request_headers) then ctx.request_headers else {};
  local realIp = if std.objectHas(headers, 'X-Real-Ip') && std.isArray(headers['X-Real-Ip']) then headers['X-Real-Ip'] else [];
  {
    recipient: ctx.recipient,
    subject: ctx.subject,
    body: ctx.body,
    html_body: if std.objectHas(ctx, 'html_body') then ctx.html_body else null,
    template_type: ctx.template_type,
    expires_in_minutes: if std.objectHas(data, 'expires_in_minutes') && std.isNumber(data.expires_in_minutes) then data.expires_in_minutes else null,
    visitor: if std.length(realIp) > 0 then realIp[0] else null,
  }
