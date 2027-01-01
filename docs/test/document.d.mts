/** The answer as it is when /openapi.json says all of it; otherwise an error that names every difference. A body of the request that is unread is held too. */
export function documented(request: Request, response: Response): Promise<Response>
