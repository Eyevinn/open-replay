import { z } from 'zod';

/** A graphic of the installation's one list: a name and the address its layer renders. */
export const graphicInput = z.object({
  name: z.string().trim().min(1).max(200),
  /** Checked by `graphicAddressError`, which words the refusal. */
  address: z.string().min(1),
});
export const graphicPatch = graphicInput.partial();
export const graphicSchema = z.object({ id: z.string(), name: z.string(), address: z.string(), createdAt: z.string(), updatedAt: z.string() });

export interface GraphicDoc {
  _id: string;
  _rev?: string;
  type: 'graphic';
  name: string;
  address: string;
  createdAt: string;
  updatedAt: string;
}
