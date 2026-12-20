import { loadLocalEnv } from "./_env-loader";
import { getPool, query } from "../src/lib/db";
import { inferResourceMetadata } from "../src/lib/auto-tagger";

loadLocalEnv();

async function main() {
  console.log("Scanning existing resources for metadata auto-tagging...");

  const res = await query<{
    id: string;
    title: string;
    file_name: string;
    folder_path: string | null;
    subject_code: string | null;
    semester: string | null;
    resource_type: string;
    exam_type: string | null;
    academic_year: string | null;
    tags: string[] | null;
  }>(
    `SELECT
       r.id, r.title, r.file_name, df.folder_path,
       r.subject_code, r.semester, r.resource_type, r.exam_type, r.academic_year, r.tags
     FROM resources r
     LEFT JOIN drive_folders df
       ON df.account_name = r.account_name AND df.drive_folder_id = r.parent_drive_id
     WHERE r.is_deleted = FALSE`
  );

  const rows = res.rows;
  console.log(`Found ${rows.length} active resource(s). Inferring tags...`);

  const BATCH_SIZE = 200;
  let updatedCount = 0;

  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    const slice = rows.slice(start, start + BATCH_SIZE);
    const ids: string[] = [];
    const subjectCodes: (string | null)[] = [];
    const semesters: (string | null)[] = [];
    const resourceTypes: string[] = [];
    const examTypes: (string | null)[] = [];
    const academicYears: (string | null)[] = [];
    const tagsJsonList: string[] = [];

    for (const row of slice) {
      const inferred = inferResourceMetadata({
        folderPath: row.folder_path,
        fileName: row.file_name,
        title: row.title,
      });

      const mergedTags = Array.from(
        new Set([...(row.tags || []), ...inferred.tags])
      ).slice(0, 15);

      ids.push(row.id);
      subjectCodes.push(row.subject_code || inferred.subjectCode);
      semesters.push(row.semester || inferred.semester);
      resourceTypes.push(
        row.resource_type && row.resource_type !== "other"
          ? row.resource_type
          : inferred.resourceType
      );
      examTypes.push(row.exam_type || inferred.examType);
      academicYears.push(row.academic_year || inferred.academicYear);
      tagsJsonList.push(JSON.stringify(mergedTags));
    }

    await query(
      `UPDATE resources AS r
       SET subject_code = v.subject_code,
           semester = v.semester,
           resource_type = v.resource_type,
           exam_type = v.exam_type,
           academic_year = v.academic_year,
           tags = ARRAY(SELECT jsonb_array_elements_text(v.tags_json)),
           updated_at = NOW()
       FROM UNNEST(
         $1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[]
       ) AS v(id, subject_code, semester, resource_type, exam_type, academic_year, tags_json)
       WHERE r.id = v.id`,
      [
        ids,
        subjectCodes,
        semesters,
        resourceTypes,
        examTypes,
        academicYears,
        tagsJsonList,
      ]
    );

    updatedCount += slice.length;
    console.log(`Tagged ${updatedCount} / ${rows.length} resources...`);
  }

  console.log(`Auto-tag backfill complete (${updatedCount} updated).`);
  await getPool().end();
}

main().catch(async (err) => {
  console.error("Tag backfill failed:", err);
  await getPool().end().catch(() => undefined);
  process.exit(1);
});
