interface Job {
  topic: string;
  payload: unknown;
}

const queue: Job[] = [];

export function enqueue(topic: string, payload: unknown): void {
  queue.push({ topic, payload });
}

export function drain(topic: string): unknown[] {
  const jobs = queue.filter((job) => job.topic === topic);
  for (const job of jobs) queue.splice(queue.indexOf(job), 1);
  return jobs.map((job) => job.payload);
}

export function clearQueue(): void {
  queue.length = 0;
}
