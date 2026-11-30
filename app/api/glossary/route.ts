import { z } from 'zod';
import { withUser } from '@/lib/server/auth';
import { query, withTransaction } from '@/lib/server/db';
import { json, readJson } from '@/lib/server/http';

const itemSchema = z.object({
  src: z.string().trim().min(1).max(80),
  tgt: z.string().trim().min(1).max(80),
  keyterm: z.boolean().optional().default(true),
});

const putSchema = z.object({
  items: z.array(itemSchema).max(100),
});

type GlossaryRow = { src: string; tgt: string; keyterm: boolean };

async function listGlossary(): Promise<GlossaryRow[]> {
  return query<GlossaryRow>(
    `SELECT src, tgt, keyterm FROM glossary ORDER BY position ASC, id ASC`,
  );
}

export async function GET() {
  return withUser(async () => json({ items: await listGlossary() }));
}

export async function PUT(request: Request) {
  return withUser(async () => {
    const body = await readJson(request, putSchema);
    await withTransaction(async (client) => {
      await client.query(`DELETE FROM glossary`);
      for (const [index, item] of body.items.entries()) {
        await client.query(
          `INSERT INTO glossary (src, tgt, keyterm, position) VALUES ($1, $2, $3, $4)`,
          [item.src, item.tgt, item.keyterm, index + 1],
        );
      }
    });
    return json({ items: await listGlossary() });
  });
}
