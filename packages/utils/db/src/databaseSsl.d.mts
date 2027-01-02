export interface ResolvedDatabaseConnection {
  connectionString: string;
  ssl: false | { rejectUnauthorized: true; ca?: string } | undefined;
}

export declare function resolveDatabaseConnection(
  connectionString: string,
  env?: Record<string, string | undefined>,
): ResolvedDatabaseConnection;
