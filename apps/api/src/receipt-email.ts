import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id } from './contracts.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { SalesService } from './sales.js';
import { audit, WorkspaceService } from './workspace.js';

const address = z.string().trim().max(254).pipe(z.email());
const sendRequest = z.strictObject({
  recipient: address.transform((email) => {
    const separator = email.lastIndexOf('@');
    return email.slice(0, separator) + email.slice(separator).toLowerCase();
  }),
  confirmed: z.literal(true),
});
const accepted = z.object({ id: z.string().min(1).max(128) });

function emailProvider() {
  const key = process.env.POS_RESEND_API_KEY?.trim();
  const from = address.safeParse(process.env.POS_RECEIPT_EMAIL_FROM);
  if (!key || !from.success) return null;
  const testUrl = process.env.NODE_ENV !== 'production' && process.env.POS_RESEND_TEST_URL;
  const url = testUrl && /^http:\/\/127\.0\.0\.1:\d{1,5}\/emails$/u.test(testUrl)
    ? testUrl : 'https://api.resend.com/emails';
  return { key, sender: from.data, url };
}

type EmailRow = { id: string; sender: string; subject: string; body: string; acceptedAt: Date | null; retryable: boolean };

@ApiTags('Receipt email')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/receipt-email')
export class ReceiptEmailController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService,
    @Inject(SalesService) private readonly sales: SalesService) {}

  @Get()
  @ApiOperation({ summary: 'Check whether the caller can email a receipt' })
  availability(@CurrentIdentity() user: Identity, @Param('businessId') target: string) {
    return this.workspace.inBusiness(user, parse(id, target), 'sales.read', async (_client, membership) =>
      ({ data: { enabled: membership.permissions.includes('sales.write') && Boolean(emailProvider()) } }));
  }

  @Post(':saleId')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({ summary: 'Send the original receipt after the cashier confirms the email address' })
  async send(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('saleId') receiptId: string, @Body() input: unknown) {
    const business = parse(id, target);
    const saleId = parse(id, receiptId);
    const { recipient } = parse(sendRequest, input);
    const provider = emailProvider();
    if (!provider) throw new ApiError(503, 'RECEIPT_EMAIL_UNAVAILABLE', 'Receipt email is unavailable on this server.');
    const sale = await this.sales.get(user, business, saleId);
    const subject = `Receipt ${sale.number}`;
    const message = await this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      const { rows: [profile] } = await client.query<{
        name: string; address: string | null; phone: string | null; email: string | null;
        taxNumber: string | null; header: string | null; footer: string | null; showContact: boolean;
      }>(`SELECT name, address, phone, email, tax_number AS "taxNumber", receipt_header AS header,
            receipt_footer AS footer, receipt_show_contact AS "showContact"
          FROM businesses WHERE id = $1`, [business]);
      const contact = profile?.showContact ? [
        profile.address,
        [profile.phone, profile.email].filter(Boolean).join(' · ') || null,
        profile.taxNumber ? `Tax No: ${profile.taxNumber}` : null,
      ].filter((line): line is string => !!line) : [];
      const body = [
        ...(profile ? [profile.name] : []),
        ...(profile?.header ? [profile.header] : []), ...contact,
        subject, sale.createdAt.toISOString(), '',
        ...sale.items.map(({ name, sku, quantity, total }) => `${name} (${sku}) × ${quantity} — ${sale.currency} ${total}`),
        '', `Subtotal ${sale.currency} ${sale.subtotal}`, `Discount ${sale.currency} ${sale.discount}`,
        `Tax ${sale.currency} ${sale.tax}`, `Total ${sale.currency} ${sale.total}`,
        ...(profile?.footer ? ['', profile.footer] : []),
      ].join('\n');
      const { rows: [created] } = await client.query<{ id: string }>(`
        INSERT INTO receipt_emails (business_id,sale_id,recipient,sender,subject,body,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (business_id,sale_id,recipient) DO NOTHING RETURNING id
      `, [business, saleId, recipient, provider.sender, subject, body, user.id]);
      if (created) await audit(client, { businessId: business, actorId: user.id, action: 'request', entityType: 'receipt_email', entityId: created.id });
      const { rows: [saved] } = await client.query<EmailRow>(`
        SELECT id,sender,subject,body,accepted_at AS "acceptedAt", created_at > now() - interval '23 hours' AS retryable
        FROM receipt_emails WHERE (business_id,sale_id,recipient) = ($1,$2,$3)
      `, [business, saleId, recipient]);
      if (!saved) missing('Receipt email request not found.');
      return saved;
    });
    if (message.acceptedAt) return { data: { accepted: true } };
    if (!message.retryable) conflict('RECEIPT_EMAIL_REVIEW', 'The original send could not be confirmed. Verify delivery with the email provider.');

    let providerId: string;
    try {
      const response = await fetch(provider.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json', 'Idempotency-Key': `pos-receipt/${message.id}` },
        body: JSON.stringify({ from: message.sender, to: [recipient], subject: message.subject, text: message.body }),
      });
      if (!response.ok) throw new Error('Receipt email adapter did not accept the request.');
      providerId = accepted.parse(await response.json()).id;
    } catch {
      throw new ApiError(503, 'RECEIPT_EMAIL_RETRY', 'Email acceptance could not be confirmed. Retry with the same address.');
    }
    await this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      const { rowCount } = await client.query(`
        UPDATE receipt_emails SET provider_id = $3, accepted_at = now()
        WHERE (business_id,id) = ($1,$2) AND accepted_at IS NULL
      `, [business, message.id, providerId]);
      if (rowCount) await audit(client, { businessId: business, actorId: user.id, action: 'accept', entityType: 'receipt_email', entityId: message.id });
    });
    return { data: { accepted: true } };
  }
}
