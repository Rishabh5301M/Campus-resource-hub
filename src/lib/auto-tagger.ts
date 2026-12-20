export const RESOURCE_TYPES = [
  "notes",
  "pyq",
  "assignment",
  "solutions",
  "book",
  "syllabus",
  "other",
] as const;

export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const EXAM_TYPES = ["mid-sem", "end-sem", "quiz"] as const;
export type ExamType = (typeof EXAM_TYPES)[number] | null;

export interface InferredResourceMetadata {
  subjectCode: string | null;
  semester: string | null;
  resourceType: ResourceType;
  examType: ExamType;
  academicYear: string | null;
  tags: string[];
}

const EXCLUDED_CODE_PREFIXES = new Set([
  "SEM",
  "PDF",
  "DOC",
  "DOCX",
  "PPT",
  "PPTX",
  "XLS",
  "XLSX",
  "ZIP",
  "IMG",
  "PNG",
  "JPG",
  "JPEG",
  "EXP",
  "LAB",
  "SET",
  "MOD",
  "UNIT",
  "PART",
  "YEAR",
  "PAGE",
  "CHAP",
  "CH",
  "LEC",
  "PYQ",
  "MID",
  "END",
]);

/**
 * Infers structured academic metadata from folder_path, fileName, and title.
 * Safe for both browser (UploadModal) and Node/CLI usage.
 */
export function inferResourceMetadata(params: {
  folderPath?: string | null;
  fileName?: string | null;
  title?: string | null;
}): InferredResourceMetadata {
  const folderPath = (params.folderPath || "").trim();
  const fileName = (params.fileName || "").trim();
  const title = (params.title || "").trim();
  const combined = `${folderPath} ${fileName} ${title}`.trim();
  const lower = combined.toLowerCase();

  // 1. Subject Code (e.g. "MA 11011", "CS2001", "EC-1002", "PH1001")
  let subjectCode: string | null = null;
  const codeRegex = /\b([A-Za-z]{2,4})[\s_-]?(\d{3,5})\b/g;
  for (const match of combined.matchAll(codeRegex)) {
    const prefix = match[1].toUpperCase();
    const digits = match[2];
    if (EXCLUDED_CODE_PREFIXES.has(prefix)) continue;
    subjectCode = `${prefix}${digits}`;
    break;
  }

  // 2. Semester (e.g. "SEM 2", "SEM2", "Semester 3")
  let semester: string | null = null;
  const semMatch =
    combined.match(/\bsem(?:ester)?[\s._-]*([1-8])\b/i) ||
    combined.match(/\bS([1-8])\b/);
  if (semMatch?.[1]) {
    semester = `Sem ${semMatch[1]}`;
  }

  // 3. Exam Type (mid-sem, end-sem, quiz)
  let examType: ExamType = null;
  if (/\b(mid[\s_-]?sem|mid[\s_-]?term|midsem|mst)\b/i.test(lower)) {
    examType = "mid-sem";
  } else if (
    /\b(end[\s_-]?sem|end[\s_-]?term|endsem|final[\s_-]?exam)\b/i.test(lower)
  ) {
    examType = "end-sem";
  } else if (/\b(quiz|class[\s_-]?test|ct[\s_-]?[123]|sessional)\b/i.test(lower)) {
    examType = "quiz";
  }

  // 4. Resource Type
  let resourceType: ResourceType = "other";
  if (/\b(syllabus|curriculum|course[\s_-]?outline)\b/i.test(lower)) {
    resourceType = "syllabus";
  } else if (
    /\b(solution|solutions|solved|answer[\s_-]?key|answers)\b/i.test(lower)
  ) {
    resourceType = "solutions";
  } else if (
    /\b(assignment|assign|tutorial|tut\b|worksheet|homework|problem[\s_-]?set)\b/i.test(
      lower
    )
  ) {
    resourceType = "assignment";
  } else if (
    /\b(pyq|pyqs|previous[\s_-]?year|question[\s_-]?paper|qp\b)\b/i.test(lower) ||
    examType !== null
  ) {
    resourceType = "pyq";
  } else if (
    /\b(book|textbook|reference[\s_-]?book|edition)\b/i.test(lower)
  ) {
    resourceType = "book";
  } else if (
    /\b(notes|note\b|lecture|lec[\s_-]?\d*|unit[\s_-]?\d*|module[\s_-]?\d*|chapter|slides|ppt|handout|summary|cheat[\s_-]?sheet|lab|exp[\s_-]?\d*|manual|viva)\b/i.test(
      lower
    )
  ) {
    resourceType = "notes";
  }

  // 5. Academic Year (e.g. "2024", "2023-24", "2024-2025")
  let academicYear: string | null = null;
  const rangeMatch = combined.match(/\b(20(?:1[5-9]|2[0-9]))[-–/](?:20)?(\d{2})\b/);
  if (rangeMatch) {
    academicYear = `${rangeMatch[1]}-${rangeMatch[2]}`;
  } else {
    const yearMatch = combined.match(/\b(20(?:1[5-9]|2[0-9]))\b/);
    if (yearMatch?.[1]) {
      academicYear = yearMatch[1];
    }
  }

  // 6. Consolidated lowercase search/filter tags
  const tagsSet = new Set<string>();
  if (subjectCode) tagsSet.add(subjectCode.toLowerCase());
  if (semester) tagsSet.add(semester.toLowerCase());
  if (resourceType !== "other") tagsSet.add(resourceType);
  if (examType) tagsSet.add(examType);
  if (academicYear) tagsSet.add(academicYear);

  // Extract clean subject folder segments (skip generic buckets like YEAR 1 / SEM2)
  if (folderPath) {
    const segments = folderPath
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const seg of segments) {
      if (
        /^(year\s*\d+|sem(?:ester)?\s*\d+|[ab]-scheme|root folder.*)$/i.test(
          seg
        )
      ) {
        continue;
      }
      const cleanSeg = seg
        .replace(/[^\w\s-]/g, " ")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "-");
      if (cleanSeg.length >= 2 && cleanSeg.length <= 32) {
        tagsSet.add(cleanSeg);
      }
    }
  }

  return {
    subjectCode,
    semester,
    resourceType,
    examType,
    academicYear,
    tags: Array.from(tagsSet).slice(0, 12),
  };
}
