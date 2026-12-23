import { Type } from "@sinclair/typebox";
import { randomUUID } from "node:crypto";
import type { createDatabase } from "@stajz/postgres";
import type { RouteModule } from "../http/route-context.js";
import { HttpFailure } from "../http/failure.js";

const uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const query = Type.Object({ unreadOnly:Type.Optional(Type.String()), limit:Type.Optional(Type.Integer({ minimum:1,maximum:100 })),
  cursor:Type.Optional(Type.String({ pattern:uuid })) }, { additionalProperties:false });
export function createNotificationRoutes(db: ReturnType<typeof createDatabase>): RouteModule {
  return (app,ctx) => {
    app.get("/api/v1/notifications",{ schema:{ querystring:query } },async (r,p) => {
      p.header("Cache-Control","no-store");
      const { actor } = await ctx.authenticate(r);
      const q = r.query as { unreadOnly?:string; limit?:number; cursor?:string };
      if (q.unreadOnly !== undefined && !["true","false"].includes(q.unreadOnly))
        throw new HttpFailure(400,{ code:"invalid_input",message:"Liste seçenekleri geçersiz.",retryable:false });
      const limit = q.limit ?? 20;
      const [list,count] = await Promise.all([
        db.pool.query(`SELECT * FROM notifications n WHERE recipient_user_id=$1 AND (NOT $2::boolean OR read_at IS NULL)
          AND ($3::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM notifications WHERE id=$3 AND recipient_user_id=$1))
          ORDER BY created_at DESC,id DESC LIMIT $4`,[actor.userId,q.unreadOnly === "true",q.cursor ?? null,limit+1]),
        db.pool.query("SELECT count(*)::int AS count FROM notifications WHERE recipient_user_id=$1 AND read_at IS NULL",[actor.userId])
      ]);
      const hasMore = list.rows.length > limit;
      const items = list.rows.slice(0,limit).map(n => ({ id:n.id,eventType:n.event_type,title:n.title,body:n.body,
        targetType:n.target_type,targetId:n.target_id,readAt:n.read_at,createdAt:n.created_at }));
      return { items,unreadCount:count.rows[0].count,hasMore,nextCursor:hasMore ? items[items.length-1]?.id : null };
    });
    app.patch("/api/v1/notifications/:notificationId/read",async (r,p) => {
      p.header("Cache-Control","no-store");
      const { actor } = await ctx.authenticateMutation(r);
      const id = (r.params as { notificationId:string }).notificationId;
      if (!new RegExp(uuid).test(id)) throw new HttpFailure(404,{ code:"not_found",message:"Kayıt bulunamadı.",retryable:false });
      const { rows } = await db.pool.query(`UPDATE notifications SET read_at=coalesce(read_at,now())
        WHERE id=$1 AND recipient_user_id=$2 RETURNING id,read_at`,[id,actor.userId]);
      if (!rows[0]) throw new HttpFailure(404,{ code:"not_found",message:"Kayıt bulunamadı.",retryable:false });
      return { id:rows[0].id,readAt:rows[0].read_at };
    });
    app.post("/api/v1/notifications/read-all",async (r,p) => {
      p.header("Cache-Control","no-store");
      const { actor } = await ctx.authenticateMutation(r);
      const result = await db.pool.query("UPDATE notifications SET read_at=now() WHERE recipient_user_id=$1 AND read_at IS NULL",[actor.userId]);
      return { updatedCount:result.rowCount ?? 0 };
    });
  };
}
