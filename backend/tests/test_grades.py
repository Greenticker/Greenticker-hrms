"""Grade master: CTC band and track, editing, deleting, designations linked to grades, employees' grades."""
import pytest

from app.stores.db_store import db_store
from app.stores.pms_store import pms_store


@pytest.fixture
def clean_grades():
    """Start with no grades and no test designations or employees; put everything back afterwards."""
    saved = dict(db_store.grades)
    db_store.grades.clear()
    before_desig, before_emp = set(db_store.designations), set(db_store.employees)
    yield
    db_store.grades.clear()
    db_store.grades.update(saved)
    for i in set(db_store.designations) - before_desig:
        db_store.designations.pop(i, None)
    for i in set(db_store.employees) - before_emp:
        db_store.employees.pop(i, None)


def add(client, headers, **body):
    return client.post("/api/grades", headers=headers, json=body)


def test_grade_with_band_and_track(client, as_role, clean_grades):
    hr = as_role("HR")
    res = add(client, hr, code="l3", name="Professional", rank=3, track="management", minCtc="9,00,000", maxCtc=1400000)
    assert res.status_code == 201, res.text
    g = res.json()["grade"]
    assert (g["code"], g["track"], g["minCtc"], g["maxCtc"]) == ("L3", "Management", 900000, 1400000)

    assert add(client, hr, code="L3", name="Other").status_code == 409              # code taken
    assert add(client, hr, code="L4", name="professional").status_code == 409       # name taken
    assert add(client, hr, code="L4", name="Senior", minCtc=20, maxCtc=10).status_code == 400
    assert add(client, hr, code="L4", name="Senior", track="Wizard").status_code == 400
    assert add(client, hr, code="L4", name="Senior", rank=0).status_code == 400
    assert add(client, as_role("EMPLOYEE"), code="L9", name="Nine").status_code == 403


def test_edit_keeps_code_and_delete_only_when_unused(client, as_role, clean_grades):
    hr = as_role("HR")
    gid = add(client, hr, code="L2", name="Associate", minCtc=600000, maxCtc=1000000).json()["grade"]["_id"]
    res = client.put(f"/api/grades/{gid}", headers=hr, json={"code": "ZZ", "name": "Associate II", "maxCtc": 1100000})
    assert res.status_code == 200, res.text
    g = db_store.grades[gid]
    assert (g["code"], g["name"], g["maxCtc"], g["minCtc"]) == ("L2", "Associate II", 1100000, None)

    db_store.employees["emp_grade_t1"] = {"_id": "emp_grade_t1", "employeeCode": "GRD-1", "firstName": "Asha", "lastName": "Test",
                                          "status": "ACTIVE", "grade": "L2", "annualSalary": 1500000, "designation": "Tester"}
    listed = client.get("/api/grades", headers=hr).json()["grades"][0]
    assert listed["memberCount"] == 1 and listed["outsideBand"] == ["Asha Test"]
    res = client.delete(f"/api/grades/{gid}", headers=hr)
    assert res.status_code == 409 and "1 employee" in res.json()["error"]

    db_store.employees.pop("emp_grade_t1")
    assert client.delete(f"/api/grades/{gid}", headers=hr).status_code == 200
    assert gid not in db_store.grades


def test_designation_grade_and_new_employee_default(client, as_role, clean_grades):
    hr = as_role("HR")
    add(client, hr, code="L4", name="Senior Professional")
    res = client.post("/api/designations", headers=hr, json={"title": "Grade Test Engineer", "level": "L9"})
    assert res.status_code == 400 and "L9" in res.json()["error"]
    res = client.post("/api/designations", headers=hr, json={"title": "Grade Test Engineer", "level": "L4 - Senior"})
    assert res.status_code == 201 and res.json()["designation"]["level"] == "L4"

    listed = client.get("/api/grades", headers=hr).json()["grades"][0]
    assert "Grade Test Engineer" in listed["designations"]
    gid = listed["_id"]
    assert client.delete(f"/api/grades/{gid}", headers=hr).status_code == 409   # a designation uses it

    from app.routes.employees import _designation_grade
    assert _designation_grade("grade test engineer") == "L4"
    assert _designation_grade("Unknown title") is None


def test_pms_uses_the_employees_own_grade(clean_grades):
    db_store.designations["desig_grade_t"] = {"_id": "desig_grade_t", "title": "Grade Test Lead", "level": "L5 - Lead", "status": "ACTIVE"}
    db_store.employees["emp_grade_t2"] = {"_id": "emp_grade_t2", "firstName": "Ravi", "lastName": "Test", "designation": "Grade Test Lead"}
    assert pms_store.grade_of("emp_grade_t2") == "L5"                  # from the designation
    db_store.employees["emp_grade_t2"]["grade"] = "l6"
    assert pms_store.grade_of("emp_grade_t2") == "L6"                  # the employee's own grade wins
