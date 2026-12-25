import { api } from './api';

export type Round = 'TECHNICAL' | 'HR';
export type Method = 'AI' | 'RULES';
export type MatchBand = 'STRONG' | 'GOOD' | 'PARTIAL' | 'WEAK';

export interface JdQuestion {
  question: string;
  focus: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  goodAnswer: string;
}

export interface JdScreening {
  _id: string;
  candidateId?: string;
  candidateName: string;
  jobTitle?: string;
  fileName?: string;
  hasResume: boolean;
  score: number;
  keywordScore?: number;
  band: MatchBand;
  method: Method;
  matchedSkills: string[];
  missingSkills: string[];
  experienceYears?: number | null;
  experienceFit: string;
  strengths: string[];
  gaps: string[];
  summary: string;
  screenedAt: string;
  screenedBy: string;
}

export interface JobDescription {
  _id: string;
  jdNumber: string;
  title: string;
  designationId: string;
  department?: string;
  level?: string;
  experienceMin: number;
  experienceMax: number;
  skills: string[];
  specifications?: string;
  employmentType: string;
  location?: string;
  content: { summary: string; responsibilities: string[]; requirements: string[]; niceToHave: string[]; skills: string[] };
  text: string;
  generatedBy: Method;
  questions: Partial<Record<Round, { items: JdQuestion[]; method: Method; generatedAt: string; generatedBy: string }>>;
  screenings: JdScreening[];
  createdBy: string;
  createdAt: string;
  canEdit: boolean;
}

export interface JdInput {
  designationId: string;
  department?: string;
  experienceMin: number;
  experienceMax: number;
  skills: string[];
  specifications: string;
  employmentType: string;
  location: string;
}

export const jdService = {
  list: () => api.get<{ jds: JobDescription[]; aiEnabled: boolean; canEdit: boolean }>('/recruitment/jds'),
  generate: (data: JdInput) => api.post<{ jd: JobDescription; method: Method }>('/recruitment/jds/generate', data),
  update: (id: string, data: Record<string, unknown>) => api.put<{ jd: JobDescription }>(`/recruitment/jds/${id}`, data),
  remove: (id: string) => api.delete(`/recruitment/jds/${id}`),
  questions: (id: string, round: Round, count: number) =>
    api.post<{ jd: JobDescription; method: Method }>(`/recruitment/jds/${id}/questions`, { round, count }),
  /** One resume at a time: an existing candidate, or an uploaded file */
  screen: (id: string, source: { candidateId: string } | { file: File }) => {
    const fd = new FormData();
    if ('candidateId' in source) fd.append('candidateId', source.candidateId);
    else {
      fd.append('resume', source.file);
      fd.append('name', source.file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    }
    return api.upload<{ screening: JdScreening; jd: JobDescription }>(`/recruitment/jds/${id}/screen`, fd);
  },
  removeScreening: (id: string, scrId: string) => api.delete<{ jd: JobDescription }>(`/recruitment/jds/${id}/screenings/${scrId}`),
  resumePath: (id: string, scrId: string) => `/recruitment/jds/${id}/screenings/${scrId}/resume`,
};
