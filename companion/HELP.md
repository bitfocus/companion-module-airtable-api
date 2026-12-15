## Airtable

Read and write records in an [Airtable](https://airtable.com) base: create, update and delete records from buttons, and show field values from a table on buttons and in variables.

### Setup

1. Create a **personal access token** at [airtable.com/create/tokens](https://airtable.com/create/tokens) with these scopes:
   - `data.records:read`
   - `data.records:write` (for actions that change records)
   - `schema.bases:read` (optional: lets the actions offer a list of tables)
2. Under **Access**, add the base you want to use.
3. In the connection settings, paste the token and the **Base ID**. The base ID starts with `app` and is part of the base's URL; you can paste the whole URL.

### Watched tables

To show Airtable data on buttons, list the tables to watch, one per line. Their records are polled into variables and used by the feedbacks.

```
Cameras
Rundown | Show order
Crew | Today | {On site}
Scripts | | | Name, Status, Presenter
```

Each line is the table name (or ID), then optionally a **view**, a **filter formula** and a **field list**, separated by `|`. Leave a part empty to skip it, as in `Crew | | {On site}`. The `|` character can't be used inside a filter.

- A **view** limits and orders the records exactly as it does in Airtable. This is the easiest way to pick what Companion sees.
- A **filter formula** is an Airtable formula, e.g. `{Status} = "Live"`.
- A **field list** (comma-separated) reads only those fields, so only they get variables and can be used by the feedbacks. Use it for tables with many fields: 1,000 records of 10 fields is over 12,000 variables.
- **Maximum records per table** caps how many records are read from each table (up to 10,000). When a table reaches it, the connection status says so and the log names the table, as any further records are left out.
- **Poll interval**: every poll reads each watched table, using one request per 100 records. Airtable allows 5 requests per second per base, shared with any other apps using it, so allow about a quarter of a second per 100 records: 3 small tables, or one table of 300 records, should poll no faster than every second; a 1,000-record table every 3 seconds or more.

Changes made by this module's actions to a watched table are picked up straight away. The list of tables and their fields is reloaded every minute, so new tables and fields show up without editing the connection.

### Variables

Every variable for a record starts with the table's name, made lower case with spaces turned into `_`.

| Variable                                      | Description                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| `<table>_record_count`                        | Number of records read from the table                                                |
| `<table>_r1_id`, `<table>_r1_<field>` …       | Each record's ID and fields, by row (with **Name record variables by: Row number**)  |
| `<table>_<key>_id`, `<table>_<key>_<field>` … | The same, named by the value of a key field (with **Key field value**)               |
| `<table>_r1_created` …                        | When the record was created, as an ISO time in UTC (e.g. `2026-12-14T15:00:00.000Z`) |
| `last_updated`                                | When the watched records last changed                                                |

Field names are changed the same way as table names: the field `Camera Name` on row 2 of the `Cameras` table is `$(airtable:cameras_r2_camera_name)`. Lists (multiple selects, linked records, attachments) are joined with commas. Empty fields are empty, and unchecked checkboxes are `false` (when the token has the `schema.bases:read` scope).

With **Key field value**, the key field defaults to each table's primary field. This needs the `schema.bases:read` scope; without it, enter the key field. Records with a blank or repeated key are named by row instead.

### Actions

Every action that changes a record finds it either by **Record ID** (starts with `rec`) or by **Field value**: the first record whose field equals the value.

- **Create record**: one `Field name = value` per line, or a JSON object such as `{"Name": "Cam 1", "Count": 3, "Live": true}`. Returns the new record ID, which can be stored in a variable. With **Convert values to match field types** on, numbers and checkboxes (`true`/`false`) also work in the `Field = value` form.
- **Update record**: the same field format, for an existing record.
- **Set field value**: set one field to text, a number, a checkbox value, or clear it.
- **Set checkbox**: check, uncheck or toggle a checkbox field.
- **Increment number field**: add to a number field, or subtract with a negative amount. An empty field counts as 0. Returns the new value. Presses in quick succession are applied one after another, so none are lost (this also applies to **Set checkbox** toggles).
- **Delete record**
- **Get field value**: read a field from any record of any table, and return it into a variable.
- **Refresh watched records**: poll the watched tables now.

With **Convert values to match field types** on, Airtable turns text into numbers, dates and select options as needed, and creates select options that don't exist yet.

### Feedbacks

Both use the records of a watched table, picked by row, by field value or by record ID.

- **Field value matches**: equals, contains, greater/less than, empty, checked…; text comparisons ignore case.
- **Field value**: the field's value, for use in expressions and local variables.

### Limits

- One base per connection. Add another connection for another base; each base has its own rate limit.
- Airtable does not push changes, so edits made in Airtable appear on the next poll.
- If Airtable's rate limit is hit, it blocks requests for 30 seconds; the module waits and then continues.
