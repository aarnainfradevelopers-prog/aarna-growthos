export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fields: Record<string, string> = {},
    public readonly code?: string,
  ) {
    super(message);
  }
  static notFound(what = 'Record') {
    return new HttpError(404, `${what} Not Found. It May Have Been Deleted.`);
  }
  static forbidden() {
    return new HttpError(403, 'Your Role Does Not Have Access To This Action. Ask A Super Admin To Update Your Permissions.', {}, 'forbidden');
  }
  static validation(fields: Record<string, string>) {
    return new HttpError(422, 'Some Fields Need Attention.', fields, 'validation');
  }
}
